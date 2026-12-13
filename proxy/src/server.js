// Long Tail shared proxy - HTTP server.
// Single egress to CoinGecko for both entries. Client auth via X-Client-Token.
// Zero external dependencies on purpose (Node 20+ built-ins only) so it deploys anywhere.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const {
  COINGECKO_API_KEY,
  COINGECKO_BASE_URL = "https://pro-api.coingecko.com/api/v3",
  PORT = 8787,
  CLIENT_TOKENS = "",
  RATE_LIMIT_PER_MINUTE = "60",
  BREAKER_FAILURE_THRESHOLD = "5",
  BREAKER_COOLDOWN_MS = "15000",
  UPSTREAM_TIMEOUT_MS = "15000",
  SNAPSHOT_CACHE_MS = "300000",
} = loadEnv();

import { CONTRACT_VERSION, buildVerdict, snapshot, extractAuthorities, extractBetaFlags, num, nowIso, isIssuerStablecoin, pickTopPool } from "./contract-v1.js";

// ---------- env ----------

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  const out = { ...process.env };
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && out[m[1]] === undefined) out[m[1]] = m[2];
    }
  }
  return out;
}

if (!COINGECKO_API_KEY) {
  console.error("FATAL: COINGECKO_API_KEY missing. Copy .env.example to .env and set it (server env only).");
  process.exit(1);
}

const CLIENTS = new Set(CLIENT_TOKENS.split(",").map((t) => t.trim()).filter(Boolean));

// ---------- rate limiter (per client token, per minute) ----------

const buckets = new Map();
function rateLimited(token) {
  const now = Date.now();
  const b = buckets.get(token) || { count: 0, resetAt: now + 60000 };
  if (now > b.resetAt) {
    b.count = 0;
    b.resetAt = now + 60000;
  }
  b.count += 1;
  buckets.set(token, b);
  return b.count > Number(RATE_LIMIT_PER_MINUTE);
}

// ---------- circuit breaker (upstream failures) ----------

const breaker = { failures: 0, openUntil: 0 };
function breakerOpen() {
  return Date.now() < breaker.openUntil;
}
function recordUpstream(ok) {
  if (ok) breaker.failures = 0;
  else {
    breaker.failures += 1;
    if (breaker.failures >= Number(BREAKER_FAILURE_THRESHOLD)) {
      breaker.openUntil = Date.now() + Number(BREAKER_COOLDOWN_MS);
      breaker.failures = 0;
      console.error(`[breaker] opened for ${BREAKER_COOLDOWN_MS}ms after ${BREAKER_FAILURE_THRESHOLD} failures`);
    }
  }
}

// ---------- upstream fetch with timeout ----------

async function cgFetch(pathname) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), Number(UPSTREAM_TIMEOUT_MS));
  try {
    const res = await fetch(`${COINGECKO_BASE_URL}${pathname}`, {
      headers: { "x-cg-pro-api-key": COINGECKO_API_KEY, accept: "application/json" },
      signal: controller.signal,
    });
    // 400/404/422 mean "bad or unknown address", not an outage: they must not open the breaker.
    recordUpstream(res.ok || [400, 404, 422].includes(res.status));
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, status: 200, body: await res.json() };
  } catch (e) {
    recordUpstream(false);
    return { ok: false, status: 504 };
  } finally {
    clearTimeout(t);
  }
}

// ---------- snapshot cache (per upstream path, short TTL) ----------

const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < Number(SNAPSHOT_CACHE_MS)) return hit.body;
  return null;
}
function cacheSet(key, body) {
  cache.set(key, { at: Date.now(), body });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
}

// ---------- receipt persistence ----------
// Every upstream call that feeds a verdict is appended to receipts/ as JSON lines.

const RECEIPTS_DIR = path.join(process.cwd(), "receipts");
fs.mkdirSync(RECEIPTS_DIR, { recursive: true });
function writeReceipt(receipt) {
  const day = receipt.fetched_at.slice(0, 10);
  const file = path.join(RECEIPTS_DIR, `receipts-${day}.jsonl`);
  fs.appendFileSync(file, JSON.stringify(receipt) + "\n");
}

// ---------- token scan endpoint (core of both entries) ----------

async function scanToken(network, address) {
  const key = `/onchain/networks/${network}/tokens/${address}/info`;
  let info = cacheGet(key);
  let fromCache = true;
  if (!info) {
    const r = await cgFetch(key);
    writeReceipt({ endpoint: `GET ${key}`, params: { network, address }, fetched_at: nowIso(), status: r.status });
    if (!r.ok) return { error: r.status === 404 ? "token_not_found" : "upstream_error", status: r.status };
    info = r.body;
    fromCache = false;
    cacheSet(key, info);
  }

  const a = (info.data && info.data.attributes) || {};
  const name = a.name || null;
  const symbol = a.symbol || null;
  const decimals = num(a.decimals);
  const authorities = extractAuthorities(a);
  const beta = extractBetaFlags(a);

  // NSFW filter: scan still returns a verdict, but the payload is
  // marked so no client may surface it in a public feed.
  if (beta.is_nsfw) {
    return {
      snapshot: snapshot({
        data: { address, network, name: null, symbol: null, nsfw_filtered: true },
        verdict: { band: "filtered", range: null, reasons: ["Token flagged NSFW; details withheld from this surface."], confidence: "high" },
        meta: { from_cache: fromCache },
      }),
    };
  }

  // Top holders (beta) - needed for concentration evidence.
  let holders = null;
  const holdersKey = `/onchain/networks/${network}/tokens/${address}/top_holders?holders=10`;
  const holdersResp = await cgFetch(holdersKey);
  writeReceipt({ endpoint: `GET ${holdersKey}`, params: { network, address, holders: 10 }, fetched_at: nowIso(), status: holdersResp.status });
  if (holdersResp.ok) {
    const list = holdersResp.body?.data?.attributes?.holders || [];
    let total = 0;
    let lp = 0;
    for (const h of list) {
      const pct = num(h.percentage);
      if (pct === null) continue;
      total += pct;
      if (h.label === "LP" || h.is_locked === true) lp += pct;
    }
    holders = { top10TotalPercent: Math.round(total * 100) / 100, top10NonLpPercent: Math.round((total - lp) * 100) / 100, count: list.length, beta: true };
  }

  // Pools sample for liquidity context.
  // NOTE: /pools returns a bare array under data[] (not the {items:[...]} wrapper).
  let pools = null;
  let liquidity = null;
  const poolsKey = `/onchain/networks/${network}/tokens/${address}/pools`;
  const poolsResp = await cgFetch(poolsKey);
  writeReceipt({ endpoint: `GET ${poolsKey}`, params: { network, address }, fetched_at: nowIso(), status: poolsResp.status });
  if (poolsResp.ok) {
    const items = Array.isArray(poolsResp.body?.data) ? poolsResp.body.data : (poolsResp.body?.data?.items || []);
    pools = { count: items.length };
    let top = pickTopPool(items);
    if (!top && items.length) {
      // Every listed pool was skipped: ask once more, sorted by trading volume only.
      const byVolumeKey = `${poolsKey}?sort=h24_volume_usd_desc`;
      const byVolume = await cgFetch(byVolumeKey);
      writeReceipt({ endpoint: `GET ${byVolumeKey}`, params: { network, address, sort: "h24_volume_usd_desc" }, fetched_at: nowIso(), status: byVolume.status });
      if (byVolume.ok && Array.isArray(byVolume.body?.data)) top = pickTopPool(byVolume.body.data);
    }
    if (top) liquidity = { usd: Math.round(num(top.attributes.reserve_in_usd) * 100) / 100, pool_id: top.id || null };
  }

  // Top traders (beta) - additive evidence for wash-trading context.
  // Evidence only: it does NOT change the verdict, so v1 scoring stays frozen.
  let topTraders = null;
  const tradersKey = `/onchain/networks/${network}/tokens/${address}/top_traders?traders=10`;
  const tradersResp = await cgFetch(tradersKey);
  writeReceipt({ endpoint: `GET ${tradersKey}`, params: { network, address, traders: 10 }, fetched_at: nowIso(), status: tradersResp.status });
  if (tradersResp.ok) {
    const list = tradersResp.body?.data?.attributes?.traders || [];
    const r2 = (v) => (num(v) === null ? null : Math.round(num(v) * 100) / 100);
    const rows = list.slice(0, 5).map((t) => {
      const buys = num(t.total_buy_count) ?? 0;
      const sells = num(t.total_sell_count) ?? 0;
      return {
        address: typeof t.address === "string" ? t.address : null,
        realized_pnl_usd: r2(t.realized_pnl_usd),
        total_buy_usd: r2(t.total_buy_usd),
        total_sell_usd: r2(t.total_sell_usd),
        total_buy_count: buys,
        total_sell_count: sells,
      };
    });
    // A trader with >= 1,000 trades on one token is a bot / market-maker signal (label, not a score).
    const highFrequency = list.filter((t) => (num(t.total_buy_count) ?? 0) + (num(t.total_sell_count) ?? 0) >= 1000).length;
    topTraders = { count: list.length, high_frequency_count: highFrequency, high_frequency_rule: ">=1000 trades on this token", top: rows, beta: true };
  }

  const verdict = buildVerdict({ authorities, beta, holders, pools, liquidity, issuerStablecoin: isIssuerStablecoin(network, address) });

  return {
    snapshot: snapshot({
      data: {
        address,
        network,
        name,
        symbol,
        decimals,
        authorities,
        beta: { is_honeypot: beta.is_honeypot, gt_score: beta.gt_score },
        holders,
        pools,
        liquidity,
        price_usd: num(a.price_usd),
        top_traders: topTraders,
      },
      verdict,
      meta: { from_cache: fromCache },
    }),
  };
}

// ---------- wallet endpoint (Autopsy) ----------
// GET /v1/wallet/:network/:address -> one snapshot: balances + pnl (lifetime) + trades.
// trades.rows = 20 newest; trades.summary = computed over ALL trades the
// API returned for its window (fixes A3: never total volume from a 20-row sample).

const TRADE_PAGE_SIZE = 300;
const TRADE_MAX_PAGES = 3;

async function scanWallet(network, address) {
  const cacheKey = `wallet:${network}:${address}`;
  const hit = cacheGet(cacheKey);
  if (hit) return { ...hit, fromCache: true };

  const sources = [];
  const call = async (p, label, params) => {
    const r = await cgFetch(p);
    writeReceipt({ endpoint: `GET ${p}`, params, fetched_at: nowIso(), status: r.status });
    sources.push({ endpoint: label, status: r.status });
    return r;
  };
  const r2 = (v) => (num(v) === null ? null : Math.round(num(v) * 100) / 100);

  const bal = await call(`/onchain/wallets/${address}/balances?networks=${network}`, "GET /onchain/wallets/{address}/balances", { network, address });
  let balances = null;
  if (bal.ok) {
    const a = bal.body?.data?.attributes || {};
    balances = {
      rows: (a.balances || []).map((b) => ({
        symbol: typeof b.symbol === "string" ? b.symbol : null,
        balance: b.balance ?? null,
        price_usd: num(b.price_usd),
        value_usd: num(b.value_usd),
      })),
      total_value_usd: r2(a.total_value_usd),
    };
  }

  const pnlR = await call(`/onchain/wallets/${address}/pnl?networks=${network}`, "GET /onchain/wallets/{address}/pnl", { network, address });
  let pnl = null;
  if (pnlR.ok) {
    const a = pnlR.body?.data?.attributes || {};
    pnl = {
      realized_usd: r2(a.total_realized_pnl_usd),
      unrealized_usd: r2(a.total_unrealized_pnl_usd),
      period: "lifetime",
      token_stats: (a.token_stats || []).slice(0, 12).map((t) => ({
        symbol: typeof t.symbol === "string" ? t.symbol : null,
        realized_usd: r2(t.realized_pnl_usd ?? t.realized_usd),
      })),
    };
  }

  let trades = null;
  let all = [];
  let cursor = null;
  let pages = 0;
  let tradesOk = true;
  do {
    const p = `/onchain/networks/${network}/wallets/${address}/trades?per_page=${TRADE_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const r = await call(p, "GET /onchain/networks/{network}/wallets/{address}/trades", { network, address, page: pages + 1 });
    if (!r.ok) { tradesOk = pages > 0; break; }
    all = all.concat(Array.isArray(r.body?.data) ? r.body.data : []);
    cursor = r.body?.meta?.next_cursor || null;
    pages += 1;
  } while (cursor && pages < TRADE_MAX_PAGES);

  if (tradesOk) {
    const rows = all.map((t) => {
      const a = t.attributes || {};
      return { at: a.block_timestamp ?? null, kind: a.kind ?? null, volume_usd: num(a.volume_in_usd), anomalous: a.is_anomalous ?? null };
    });
    const stamps = rows.map((r) => r.at).filter(Boolean).sort();
    const volume = rows.reduce((s, r) => s + (r.volume_usd ?? 0), 0);
    trades = {
      rows: rows.slice(0, 20),
      summary: {
        count: rows.length,
        buy_count: rows.filter((r) => r.kind === "buy").length,
        sell_count: rows.filter((r) => r.kind === "sell").length,
        volume_usd: Math.round(volume * 100) / 100,
        window: { from: stamps[0] || null, to: stamps[stamps.length - 1] || null },
        complete: !cursor, // false = more pages exist beyond TRADE_MAX_PAGES; summary is partial
        api_window_max_days: 7,
      },
      next_cursor: cursor,
    };
  }

  if (!balances && !pnl && !trades) {
    const s = sources[0]?.status;
    return { error: s === 404 ? "wallet_not_found" : "upstream_error" };
  }
  const data = { wallet: address, network, balances, pnl, trades };
  const fetchedAt = nowIso(); // kept with the cache entry, so a cached reply shows its real age
  cacheSet(cacheKey, { data, sources, fetchedAt });
  return { data, sources, fetchedAt, fromCache: false };
}

// ---------- HTTP plumbing ----------

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(json);
}

// Default = team release key (APK 09c+). Override with env APP_CERT_SHA256.
const APP_CERT_SHA256 = (process.env.APP_CERT_SHA256 ||
  "84:FB:C3:E5:94:D2:AA:43:DA:05:05:20:AC:56:72:BF:EA:B2:B1:92:AB:63:63:1A:5F:97:BF:65:BD:BA:8F:60").toUpperCase();
const ASSETLINKS = [{
  relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
  target: { namespace: "android_app", package_name: "com.anonymous.seeker_app", sha256_cert_fingerprints: [APP_CERT_SHA256] },
}];

const server = http.createServer(async (req, res) => {
  // A malformed path (e.g. "//") makes new URL() throw; answer 400 instead of crashing.
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    return send(res, 400, { error: "bad_request" });
  }

  // Liveness - no auth, reveals nothing.
  if (url.pathname === "/healthz") {
    return send(res, 200, { ok: true, contract_version: CONTRACT_VERSION, breaker_open: breakerOpen(), time: nowIso() });
  }

  // Digital Asset Links: lets wallets (Phantom) verify the Seeker app's MWA identity
  // (identity.uri = this domain). Public statement, no auth, no secrets.
  // Phantom's verifier (MWA digital-asset-links lib) requires Content-Type to be EXACTLY
  // "application/json" (no charset), no redirects, and a reply within 1 s.
  if (url.pathname === "/.well-known/assetlinks.json") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return res.end(JSON.stringify(ASSETLINKS));
  }

  // Client auth gate.
  const token = req.headers["x-client-token"] || "";
  if (CLIENTS.size > 0 && !CLIENTS.has(token)) {
    return send(res, 401, { error: "unauthorized_client" });
  }
  if (rateLimited(token)) {
    return send(res, 429, { error: "rate_limited", retry_after_s: 60 });
  }
  if (breakerOpen()) {
    return send(res, 503, { error: "circuit_open", retry_after_s: Math.ceil((breaker.openUntil - Date.now()) / 1000) });
  }

  // Core scan endpoint.
  const m = url.pathname.match(/^\/v1\/token\/([a-z0-9-]+)\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  if (m && req.method === "GET") {
    try {
      const { snapshot: snap, error } = await scanToken(m[1], m[2]);
      if (error) return send(res, error === "token_not_found" ? 404 : 502, { error });
      return send(res, 200, snap);
    } catch (e) {
      console.error("[scan]", e);
      return send(res, 500, { error: "internal" });
    }
  }

  // Wallet endpoint (Autopsy).
  const w = url.pathname.match(/^\/v1\/wallet\/([a-z0-9-]+)\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  if (w && req.method === "GET") {
    try {
      const { data, sources, fetchedAt, fromCache, error } = await scanWallet(w[1], w[2]);
      if (error) return send(res, error === "wallet_not_found" ? 404 : 502, { error });
      return send(res, 200, {
        data,
        meta: { contract_version: CONTRACT_VERSION, fetched_at: fetchedAt, from_cache: fromCache, source_endpoints: sources, attribution: "Data by CoinGecko API" },
      });
    } catch (e) {
      console.error("[wallet]", e);
      return send(res, 500, { error: "internal" });
    }
  }

  return send(res, 404, { error: "not_found", hint: "GET /v1/token/{network}/{address} | GET /v1/wallet/{network}/{address}" });
});

server.listen(Number(PORT), () => {
  console.log(`longtail-proxy up on :${PORT} (contract ${CONTRACT_VERSION}, ${CLIENTS.size} client token(s) registered)`);
});
