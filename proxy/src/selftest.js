// Selftest: starts nothing, directly exercises the contract + verdict engine
// against live CoinGecko data (Pippin token, the mixed-signals demo candidate).
// Run: npm run selftest   (requires .env with COINGECKO_API_KEY)

import fs from "node:fs";
import path from "node:path";
import { buildVerdict, extractAuthorities, extractBetaFlags, snapshot, num, pickTopPool, CONTRACT_VERSION } from "./contract-v1.js";

const envPath = path.join(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const KEY = process.env.COINGECKO_API_KEY;
if (!KEY) {
  console.error("selftest: set COINGECKO_API_KEY in .env first");
  process.exit(1);
}

const TOKEN = "Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump"; // Pippin (demo candidate, mixed signals)
const BASE = process.env.COINGECKO_BASE_URL || "https://pro-api.coingecko.com/api/v3";

async function get(p) {
  const res = await fetch(`${BASE}${p}`, { headers: { "x-cg-pro-api-key": KEY } });
  return { status: res.status, body: res.ok ? await res.json() : null };
}

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; } else { fail++; console.error(`  FAIL: ${name}`); } };

// --- unit: authorities parsing (string "yes"/"no", not truthy) ---
t("authority 'no' is falsy-danger", extractAuthorities({ mint_authority: "no" }).mint_authority === false);
t("authority 'yes' is danger", extractAuthorities({ freeze_authority: "yes" }).freeze_authority === true);
t("authority null is unknown, not off", extractAuthorities({ mint_authority: null }).mint_authority_state === "unknown");
t("authority null never reads as live", extractAuthorities({ mint_authority: null }).mint_authority === false);

// --- unit: honeypot unknown never means safe ---
t("honeypot unknown maps to 'unknown'", extractBetaFlags({ is_honeypot: "unknown" }).is_honeypot === "unknown");
const vUnknown = buildVerdict({ authorities: extractAuthorities({}), beta: extractBetaFlags({ is_honeypot: "unknown" }) });
t("unknown honeypot lowers confidence", vUnknown.confidence === "medium");
t("unknown evidence never exits as clear", vUnknown.band !== "clear");
// wSOL-like: authorities off, honeypot unknown, low concentration -> still caution, not clear
const vWsolLike = buildVerdict({
  authorities: extractAuthorities({ mint_authority: "no", freeze_authority: "no" }),
  beta: extractBetaFlags({ is_honeypot: "unknown" }),
  holders: { top10NonLpPercent: 27.4 },
});
t("wsol-like unknown honeypot is caution", vWsolLike.band === "caution");
// null authorities surface as unknown reasons, never as "off"
const vNullAuth = buildVerdict({
  authorities: extractAuthorities({ mint_authority: null, freeze_authority: null }),
  beta: extractBetaFlags({ is_honeypot: false }),
});
t("null authorities cap band at caution", vNullAuth.band !== "clear");
t("null authorities say unknown", vNullAuth.reasons.some((r) => r.includes("unknown")));

// --- unit: missing holder or pool data never exits as clear ---
const safe = { authorities: extractAuthorities({ mint_authority: "no", freeze_authority: "no" }), beta: extractBetaFlags({ is_honeypot: false }) };
const good = { holders: { top10NonLpPercent: 12, count: 10 }, pools: { count: 5 }, liquidity: { usd: 1e6 } };
t("complete clean data is clear", buildVerdict({ ...safe, ...good }).band === "clear");
for (const gap of [{ holders: null }, { holders: { top10NonLpPercent: 0, count: 0 } }, { pools: null, liquidity: null }, { liquidity: null }, { pools: { count: 0 }, liquidity: null }]) {
  t(`gap ${JSON.stringify(gap)} is not clear`, buildVerdict({ ...safe, ...good, ...gap }).band === "caution");
}

// --- unit: top pool skips huge reserves with almost no trading ---
const pool = (id, reserve, vol) => ({ id, attributes: { reserve_in_usd: String(reserve), volume_usd: { h24: String(vol) } } });
t("fake billion-dollar pool is skipped", pickTopPool([pool("fake", 1.8e9, 500), pool("real", 1.4e7, 2e6)])?.id === "real");
t("fake pool with 1% daily volume is skipped", pickTopPool([pool("fake", 2.35e8, 2.7e6), pool("real", 1.4e7, 2e6)])?.id === "real");
t("large pool with real trading is kept", pickTopPool([pool("big", 1.5e8, 4e7)])?.id === "big");

// --- unit: verdict is a range, never a single number ---
t("verdict range is a 2-array", Array.isArray(vUnknown.range) && vUnknown.range.length === 2);
t("verdict band is one of three", ["clear", "caution", "danger"].includes(vUnknown.band));

// --- unit: snapshot has contract version + timestamp ---
const snap = snapshot({ data: {}, verdict: vUnknown });
t("snapshot has contract_version", snap.meta.contract_version === CONTRACT_VERSION);
t("snapshot has fetched_at", typeof snap.meta.fetched_at === "string" && snap.meta.fetched_at.length === 24);
t("snapshot has CoinGecko attribution", snap.meta.attribution === "Data by CoinGecko API");

// --- live: Pippin token (mixed-signals demo candidate) ---
console.log("live: fetching token info, top holders, pools...");
const info = await get(`/onchain/networks/solana/tokens/${TOKEN}/info`);
t("token info 200", info.status === 200);
const a = info.body?.data?.attributes || {};
console.log(`  live: name=${a.name} symbol=${a.symbol} mint_auth=${a.mint_authority} freeze_auth=${a.freeze_authority} honeypot=${a.is_honeypot} gt=${num(a.gt_score)?.toFixed(1)}`);

const holders = await get(`/onchain/networks/solana/tokens/${TOKEN}/top_holders?holders=10`);
t("top holders 200", holders.status === 200);
const hs = holders.body?.data?.attributes?.holders || [];
let total = 0, lp = 0;
for (const h of hs) { const p = num(h.percentage) ?? 0; total += p; if (h.label === "LP") lp += p; }
console.log(`  live: top10=${total.toFixed(2)}% (LP ${lp.toFixed(2)}%) -> non-LP ${(total - lp).toFixed(2)}%`);

const pools = await get(`/onchain/networks/solana/tokens/${TOKEN}/pools`);
t("pools 200", pools.status === 200);
const poolItems = Array.isArray(pools.body?.data) ? pools.body.data : (pools.body?.data?.items || []);
const bestPool = pickTopPool(poolItems);
const liquidityUsd = bestPool ? num(bestPool.attributes?.reserve_in_usd) : null;
console.log(`  live: top pool ${bestPool?.id?.slice(0, 12)}... reserve=$${liquidityUsd?.toLocaleString()}`);

// --- integration: full verdict on live data ---
const verdict = buildVerdict({
  authorities: extractAuthorities(a),
  beta: extractBetaFlags(a),
  holders: { top10NonLpPercent: Math.round((total - lp) * 100) / 100 },
  pools: { count: poolItems.length },
  liquidity: liquidityUsd !== null ? { usd: liquidityUsd } : null,
});
console.log("live verdict:", JSON.stringify(verdict, null, 2));

t("pippin band is caution or danger", ["caution", "danger"].includes(verdict.band));
t("pippin verdict cites holders beta", verdict.reasons.some((r) => r.includes("beta")));
t("pippin confidence is medium (beta involved)", verdict.confidence === "medium");

console.log(`\n${pass} passed, ${fail} failed (contract ${CONTRACT_VERSION})`);
process.exit(fail ? 1 : 0);
