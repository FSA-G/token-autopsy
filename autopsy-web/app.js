// Token Autopsy web client. Calls the shared team proxy only, never CoinGecko directly.
// No CoinGecko key in this file. All API/localStorage text is rendered via textContent (anti-XSS, QA-03).
// Default: same origin as the page (serve autopsy-web/ next to the proxy, e.g. at /autopsy/).
// Override from the browser console:
// localStorage.setItem("autopsy_proxy", "http://127.0.0.1:8787")
const PROXY = localStorage.getItem("autopsy_proxy") || "";
// Optional client token (NOT a CoinGecko key). Needed only when the proxy sets CLIENT_TOKENS:
// localStorage.setItem("autopsy_client_token", "<one of your CLIENT_TOKENS>")
const CLIENT_TOKEN = localStorage.getItem("autopsy_client_token") || "";

// Demo wallet set by lead (passed GOD audit): public, active.
const DEMO_WALLET = "4cV4JriETMfM9g68Kd6ZBsWEP8N7V9nz9h3MHC4v9u3N";
const ATTR = "Data by CoinGecko API";

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}
function fmtUSD(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "-";
  const n = Number(v);
  return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// QA-07: client-side base58 check before calling the server.
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function isSolanaAddress(a) { return B58.test(a); }

async function scan(address) {
  const res = await fetch(`${PROXY}/v1/token/solana/${address}`, {
    headers: { "X-Client-Token": CLIENT_TOKEN },
  });
  if (res.status === 404) throw new Error("token not found on Solana");
  if (!res.ok) throw new Error(`server ${res.status}`);
  return res.json();
}

function bandLabel(b) {
  return { danger: "DANGER", caution: "CAUTION", clear: "LOW RISK", filtered: "FILTERED" }[b] || String(b).toUpperCase();
}

function showMsg(text, isErr) {
  const out = document.getElementById("out");
  out.textContent = "";
  out.appendChild(el("p", text, isErr ? "hint err" : "hint"));
}

function render(snap) {
  const v = snap.verdict, d = snap.data;
  const out = document.getElementById("out");
  out.textContent = "";
  const h = el("h2");
  h.appendChild(el("span", `${d.name || d.address}${d.symbol ? " (" + d.symbol + ")" : ""}`));
  const badge = el("span", `${bandLabel(v.band)} ${v.range ? v.range[0] + "–" + v.range[1] : "-"}`);
  badge.className = "band " + v.band;
  h.appendChild(badge);
  h.style.marginTop = ".9rem";
  out.appendChild(h);
  const conf = el("p", "Confidence: ", "conf");
  conf.appendChild(el("b", v.confidence === "medium" ? "medium" : "high"));
  if (v.confidence === "medium") conf.appendChild(el("em", " (uses beta data)"));
  out.appendChild(conf);
  const ul = el("ul");
  for (const r of v.reasons) ul.appendChild(el("li", r));
  out.appendChild(ul);
  out.appendChild(el("p", `Source: ${snap.meta.source_endpoint || "proxy /v1"} · fetched ${snap.meta.fetched_at} · contract ${snap.meta.contract_version}`, "src"));
  out.appendChild(el("p", ATTR + ".", "attr"));
}

// --- Watchlist (localStorage, no backend) ---
const WKEY = "autopsy_watchlist";
function getWatch() {
  try {
    const w = JSON.parse(localStorage.getItem(WKEY) || "[]");
    return Array.isArray(w) ? w.filter((a) => typeof a === "string" && isSolanaAddress(a)) : [];
  } catch { return []; }
}
function saveWatch(addr) {
  const w = getWatch();
  if (!w.includes(addr)) localStorage.setItem(WKEY, JSON.stringify([addr, ...w].slice(0, 20)));
}
async function runScan(addr) {
  if (!isSolanaAddress(addr)) { showMsg("Invalid Solana token address.", true); return false; }
  showMsg("Checking…");
  try { render(await scan(addr)); return true; }
  catch (err) { showMsg("Failed: " + err.message + ".", true); return false; }
}
function renderWatch() {
  const box = document.getElementById("watch");
  if (!box) return;
  box.textContent = "";
  box.appendChild(el("h3", "Watchlist"));
  const w = getWatch();
  if (!w.length) {
    box.appendChild(el("p", "No tokens saved yet. Every token you scan is added here (this browser only).", "hint"));
    return;
  }
  const ul = el("ul");
  for (const a of w) {
    const li = el("li", null, "mono");
    const link = el("a", a);
    link.href = "#";
    link.addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById("addr").value = a;
      runScan(a);
    });
    li.appendChild(link);
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

// --- Wallet data normalisation: /v1/wallet route OR static snapshot ---
function fmtShort(iso) { return String(iso).slice(0, 16).replace("T", " "); }
function fromWalletRoute(snap, source) {
  const d = snap.data || {};
  const rows = (d.trades && d.trades.rows) || [];
  const sum = (d.trades && d.trades.summary) || null;
  const anom = rows.filter((t) => t.anomalous === true).length;
  return {
    wallet: d.wallet, source,
    fetchedAt: (snap.meta && snap.meta.fetched_at) || "?",
    balances: {
      rows: ((d.balances && d.balances.rows) || []).map((b) => ({ symbol: b.symbol, value: b.value_usd })),
      total: d.balances ? d.balances.total_value_usd : null,
    },
    pnl: { realized: d.pnl ? d.pnl.realized_usd : null, unrealized: d.pnl ? d.pnl.unrealized_usd : null },
    trades: sum ? { count: sum.count, buys: sum.buy_count, sells: sum.sell_count, volume: sum.volume_usd,
      window: `${fmtShort(sum.window.from)} – ${fmtShort(sum.window.to)} UTC` } : null,
    rowsShown: rows.length, anom,
  };
}
function fromSnapshot(snap) {
  if (snap && snap.data && snap.meta) return fromWalletRoute(snap, "frozen snapshot data/wallet-demo.json");
  return null;
}
function signCls(v) {
  const n = Number(v);
  return v === null || v === undefined || Number.isNaN(n) || n === 0 ? undefined : (n > 0 ? "pos" : "neg");
}
function stat(box, value, label, cls) {
  const s = el("div", null, "stat");
  s.appendChild(el("b", value, cls));
  s.appendChild(el("span", label));
  box.appendChild(s);
}

// --- Demo wallet panel (live /v1/wallet, fallback snapshot) ---
async function renderWallet() {
  const box = document.getElementById("wallet");
  if (!box) return;
  box.textContent = "";
  box.appendChild(el("h3", "Demo wallet"));
  // Video recording mode: ?beku=1 or ?frozen=1 -> frozen snapshot (figures = saved receipt).
  const q = new URLSearchParams(location.search);
  const frozen = q.get("beku") === "1" || q.get("frozen") === "1";
  let view = null;
  try {
    if (frozen) throw new Error("frozen mode");
    const res = await fetch(`${PROXY}/v1/wallet/solana/${DEMO_WALLET}`, { headers: { "X-Client-Token": CLIENT_TOKEN } });
    if (!res.ok) throw new Error(`wallet ${res.status}`);
    view = fromWalletRoute(await res.json(), "proxy /v1/wallet");
  } catch {
    try {
      const res = await fetch("data/wallet-demo.json", { cache: "no-store" });
      if (!res.ok) throw new Error("missing");
      view = fromSnapshot(await res.json());
    } catch { view = null; }
  }
  if (!view) {
    box.appendChild(el("p", "Demo wallet data is unavailable (server did not answer and snapshot is missing).", "hint err"));
    return;
  }
  box.appendChild(el("p", view.wallet, "mono"));
  const grid = el("div", null, "stats");
  stat(grid, fmtUSD(view.balances.total), `Portfolio · ${view.balances.rows.length} positions`);
  stat(grid, fmtUSD(view.pnl.realized), "Realized PnL (lifetime)", signCls(view.pnl.realized));
  stat(grid, fmtUSD(view.pnl.unrealized), "Unrealized PnL (lifetime)", signCls(view.pnl.unrealized));
  if (view.trades) stat(grid, `${view.trades.count}`, `Trades · ${view.trades.buys} buys / ${view.trades.sells} sells`);
  box.appendChild(grid);

  const n = view.balances.rows.length;
  box.appendChild(el("p", n > 7 ? "Top 7 positions:" : "Positions:"));
  const ul = el("ul");
  for (const b of view.balances.rows.slice(0, 7)) {
    const li = el("li");
    li.appendChild(el("b", b.symbol || "?"));
    li.appendChild(document.createTextNode(`: ${fmtUSD(b.value)}`));
    ul.appendChild(li);
  }
  box.appendChild(ul);
  box.appendChild(el("p", "PnL covers the whole wallet history (lifetime), not the sum of the tokens shown.", "hint"));
  if (view.trades) {
    box.appendChild(el("p", `Trade volume ${fmtUSD(view.trades.volume)} over ${view.trades.window}; ${view.rowsShown} latest rows loaded${view.anom ? `, ${view.anom} flagged anomalous` : ""}.`, "hint"));
  }
  const isLive = view.source === "proxy /v1/wallet";
  box.appendChild(el("p", `Fetched ${view.fetchedAt} (${view.source}). ${isLive ? "Live figures: they change on every call while the wallet is active." : "Frozen snapshot: figures are fixed and match the saved receipt."}`, "src"));
  box.appendChild(el("p", ATTR + ".", "attr"));
}

document.getElementById("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const addr = document.getElementById("addr").value.trim();
  if (await runScan(addr)) { saveWatch(addr); renderWatch(); }
});
renderWatch();
renderWallet();
