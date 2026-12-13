// Token Autopsy web client. Calls the shared team proxy only, never CoinGecko directly.
// No CoinGecko key in this file. All API/localStorage text is rendered via textContent (anti-XSS).
// Default: same origin as the page (serve autopsy-web/ next to the proxy, e.g. at /autopsy/).
// Override from the browser console:
// localStorage.setItem("autopsy_proxy", "http://127.0.0.1:8787")
const PROXY = localStorage.getItem("autopsy_proxy") || "";
// Optional client token (NOT a CoinGecko key). Needed only when the proxy sets CLIENT_TOKENS:
// localStorage.setItem("autopsy_client_token", "<one of your CLIENT_TOKENS>")
const CLIENT_TOKEN = localStorage.getItem("autopsy_client_token") || "";

// Demo wallet: a public, active Solana address.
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

// Client-side base58 check before calling the server.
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
  const ins = insights(snap);
  if (ins) renderInsights(out, ins);
  out.appendChild(el("p", `Source: ${snap.meta.source_endpoint || "proxy /v1"} · fetched ${snap.meta.fetched_at} · contract ${snap.meta.contract_version}`, "src"));
  out.appendChild(el("p", ATTR + ".", "attr"));
  if (v.band !== "filtered") renderShare(out, snap, ins);
}

// --- What the numbers mean: plain-language findings from the same response ---
function fmtShortUSD(v) {
  const n = Number(v);
  if (n >= 999.95e6) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 999.95e3) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}
function insights(snap) {
  const d = snap.data;
  const h = d.holders;
  // Traders arrive sorted by realized profit; keep only the ones that made money.
  const winners = ((d.top_traders && d.top_traders.top) || []).filter((t) => t.realized_pnl_usd > 0);
  const booked = winners.reduce((s, t) => s + t.realized_pnl_usd, 0);
  const pool = d.liquidity && d.liquidity.usd > 0 ? d.liquidity.usd : null;
  const supply = h && h.count > 0 && h.top10TotalPercent <= 100
    ? { top: h.top10NonLpPercent, lp: Math.max(0, h.top10TotalPercent - h.top10NonLpPercent), rest: 100 - h.top10TotalPercent }
    : null;
  let lead = null;
  if (winners.length > 1) {
    lead = `The top ${winners.length} traders have already booked ${fmtShortUSD(booked)} in profit.`;
    if (pool) lead += ` The top pool holds ${fmtShortUSD(pool)} today.`;
  } else if (supply) {
    lead = `The largest wallets (up to 10) control ${supply.top.toFixed(1)}% of the supply.`;
    if (pool) lead += ` The top pool holds ${fmtShortUSD(pool)}.`;
  }
  return lead ? { lead, winners: winners.length, booked, pool, supply } : null;
}
function bar(parts) {
  const track = el("div", null, "track");
  for (const [pct, cls] of parts) {
    if (!(pct > 0)) continue;
    const i = el("i", null, cls);
    i.style.width = `${pct}%`;
    track.appendChild(i);
  }
  return track;
}
function barRow(label, value, parts) {
  const row = el("div", null, "row");
  const head = el("div");
  head.appendChild(el("span", label));
  head.appendChild(el("b", value));
  row.appendChild(head);
  row.appendChild(bar(parts));
  return row;
}
function supplyParts(s) {
  return [[s.top, "c1", "Largest wallets"], [s.lp, "c2", "Largest pools and locked"], [s.rest, "c3", "Everyone else"]];
}
function renderInsights(out, ins) {
  const box = el("div", null, "insight");
  box.appendChild(el("h3", "What this means"));
  box.appendChild(el("p", ins.lead, "lead"));
  if (ins.winners > 1 && ins.pool) {
    const max = Math.max(ins.booked, ins.pool);
    box.appendChild(barRow(`Profit booked by the top ${ins.winners} traders`, fmtShortUSD(ins.booked), [[ins.booked / max * 100, "c1"]]));
    box.appendChild(barRow("Top pool reserve today", fmtShortUSD(ins.pool), [[ins.pool / max * 100, "c2"]]));
  }
  if (ins.supply) {
    box.appendChild(barRow("Who holds the supply", "", supplyParts(ins.supply)));
    const legend = el("ul", null, "legend");
    for (const [pct, cls, name] of supplyParts(ins.supply)) {
      const li = el("li");
      li.appendChild(el("i", null, cls));
      li.appendChild(document.createTextNode(`${name} ${pct.toFixed(1)}%`));
      legend.appendChild(li);
    }
    box.appendChild(legend);
  }
  const notes = ["Beta data, context only: this does not change the score."];
  if (ins.winners > 1) notes.push("Booked profit is past trading, not money still in the pool. It can be overstated when a wallet sells tokens it received by transfer instead of buying them. Very active traders are often bots or market makers.");
  if (ins.supply) notes.push("Large wallets can belong to exchanges.");
  box.appendChild(el("p", notes.join(" "), "hint"));
  out.appendChild(box);
}

// --- Share: link, X post draft, image. Nothing is sent until the user posts it. ---
function shareLink(address) { return `${location.origin}${location.pathname}?token=${address}`; }
function tokenLabel(d) { return d.symbol || d.name || `${d.address.slice(0, 4)}…${d.address.slice(-4)}`; }
function verdictText(v) { return `${bandLabel(v.band)} ${v.range[0]}–${v.range[1]}`; }
function renderShare(out, snap, ins) {
  const d = snap.data;
  const link = shareLink(d.address);
  const text = [`Token Autopsy: ${tokenLabel(d)} is ${verdictText(snap.verdict)} out of 100 for risk.`, ins && ins.lead, `${ATTR} (holder and trader data in beta)`].filter(Boolean).join("\n\n");
  const box = el("div", null, "share");
  const post = el("a", "Post on X");
  post.href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`;
  post.target = "_blank";
  post.rel = "noopener";
  const copy = el("button", "Copy link");
  const save = el("button", "Save image");
  const status = el("p", "", "hint");
  copy.type = save.type = "button";
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(link); status.textContent = "Link copied. It opens a fresh scan of this token."; }
    catch { status.textContent = link; }
  });
  save.addEventListener("click", () => {
    drawCard(snap, ins).toBlob((blob) => {
      if (!blob) { status.textContent = "Could not create the image."; return; }
      const a = el("a");
      a.href = URL.createObjectURL(blob);
      a.download = `token-autopsy-${d.address.slice(0, 8)}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      status.textContent = "Image saved.";
    }, "image/png");
  });
  box.append(post, copy, save);
  out.append(box, status);
}
const CARD_COLORS = { c1: "#D9822B", c2: "#4F9A2F", c3: "#8B988E" };
function drawCard(snap, ins) {
  const v = snap.verdict, d = snap.data, W = 1200, L = 64, R = W - 64;
  const c = document.createElement("canvas");
  c.width = W; c.height = 675;
  const g = c.getContext("2d");
  const font = (weight, size) => { g.font = `${weight} ${size}px "Segoe UI", system-ui, Roboto, Arial, sans-serif`; };
  const put = (text, x, y, color, align = "left") => { g.fillStyle = color; g.textAlign = align; g.fillText(text, x, y); };
  const strip = (y, parts) => {
    g.fillStyle = "#26332A"; g.fillRect(L, y, R - L, 22);
    let x = L;
    for (const [pct, cls] of parts) {
      const w = (R - L) * pct / 100;
      g.fillStyle = CARD_COLORS[cls]; g.fillRect(x, y, w, 22);
      x += w;
    }
  };
  g.fillStyle = "#0E1A10"; g.fillRect(0, 0, W, 675);
  g.fillStyle = "#8DC63F"; g.fillRect(0, 0, W, 10);
  font(700, 26); put("TOKEN AUTOPSY", L, 70, "#A8DA6A");

  const badge = verdictText(v);
  font(800, 36);
  const bw = g.measureText(badge).width + 48;
  g.fillStyle = { danger: "#FFB4B4", caution: "#FFD58A", clear: "#B9E58A" }[v.band] || "#C9CEC9";
  g.fillRect(R - bw, 92, bw, 60);
  put(badge, R - bw / 2, 135, "#0F1A12", "center");
  font(800, 56);
  let name = [...(d.name || tokenLabel(d))];
  const room = R - L - bw - 32;
  if (g.measureText(name.join("")).width > room) {
    while (name.length > 1 && g.measureText(name.join("") + "…").width > room) name.pop();
    name.push("…");
  }
  put(name.join(""), L, 142, "#FFFFFF");

  // Headline, wrapped by words.
  font(700, 38);
  let y = 222, line = "";
  for (const word of (ins ? ins.lead : v.reasons[0] || "").split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > R - L) { put(line, L, y, "#EAF2E6"); y += 50; line = word; } else line = next;
  }
  put(line, L, y, "#EAF2E6");

  const labelled = (top, label, value, parts) => {
    font(600, 24); put(label, L, top, "#C6D2C8"); put(value, R, top, "#FFFFFF", "right");
    strip(top + 14, parts);
  };
  const hasProfit = ins && ins.winners > 1 && ins.pool;
  if (hasProfit) {
    const max = Math.max(ins.booked, ins.pool);
    labelled(340, `Profit booked by the top ${ins.winners} traders`, fmtShortUSD(ins.booked), [[ins.booked / max * 100, "c1"]]);
    labelled(418, "Top pool reserve", fmtShortUSD(ins.pool), [[ins.pool / max * 100, "c2"]]);
  }
  if (ins && ins.supply) {
    const top = hasProfit ? 496 : 400;
    labelled(top, "Who holds the supply", "", supplyParts(ins.supply));
    let x = L;
    font(600, 22);
    for (const [pct, cls, label] of supplyParts(ins.supply)) {
      const t = `${label} ${pct.toFixed(1)}%`;
      g.fillStyle = CARD_COLORS[cls]; g.fillRect(x, top + 52, 18, 18);
      put(t, x + 28, top + 69, "#C6D2C8");
      x += g.measureText(t).width + 68;
    }
  }
  font(600, 22);
  put(`${ATTR} (holder and trader data in beta) · ${fmtShort(snap.meta.fetched_at)} UTC`, L, 612, "#A9B8AC");
  put(`${location.host}${location.pathname}`, L, 644, "#A8DA6A");
  return c;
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
  box.appendChild(el("p", `Fetched ${view.fetchedAt} (${view.source}). ${isLive ? "Live figures, cached for up to 5 minutes. They change while the wallet is active." : "Frozen snapshot: figures are fixed and match the saved receipt."}`, "src"));
  box.appendChild(el("p", ATTR + ".", "attr"));
}

document.getElementById("f").addEventListener("submit", (e) => {
  e.preventDefault();
  scanAndSave(document.getElementById("addr").value.trim());
});
async function scanAndSave(addr) {
  if (await runScan(addr)) { saveWatch(addr); renderWatch(); }
}
renderWatch();
renderWallet();
// Shared link: ?token=<address> opens the report straight away.
const shared = new URLSearchParams(location.search).get("token");
if (shared) {
  document.getElementById("addr").value = shared.trim();
  scanAndSave(shared.trim());
}
