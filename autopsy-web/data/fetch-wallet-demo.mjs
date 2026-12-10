// Freeze the demo-wallet snapshot used by Token Autopsy's recording mode (?frozen=1).
// Run manually, never as part of a deploy:
//   AUTOPSY_CLIENT_TOKEN=<token, if your proxy needs one> node data/fetch-wallet-demo.mjs <proxyUrl> [wallet]
// Source: your own proxy, GET /v1/wallet/solana/{address} (contract v1).
// No CoinGecko key is needed here: the key lives only in the proxy's server environment.
// Output: data/wallet-demo.json + receipts/scan-wallet-<date>.json (identical content).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROXY = process.argv[2];
const WALLET = process.argv[3] || "4cV4JriETMfM9g68Kd6ZBsWEP8N7V9nz9h3MHC4v9u3N";
const TOKEN = process.env.AUTOPSY_CLIENT_TOKEN || "";
if (!PROXY) { console.error("usage: node data/fetch-wallet-demo.mjs <proxyUrl> [wallet]"); process.exit(1); }

const res = await fetch(`${PROXY}/v1/wallet/solana/${WALLET}`, { headers: { "X-Client-Token": TOKEN } });
if (!res.ok) { console.error(`proxy ${res.status}`); process.exit(1); }
const body = await res.json();
const raw = JSON.stringify(body);

// Gate before saving: attribution present, summary consistent, no key-like strings.
const keyHeader = ["x", "cg", "pro", "api", "key"].join("-");
const keyLike = new RegExp(`CG-[A-Za-z0-9]{10,}|${keyHeader}`, "i");
const s = body?.data?.trades?.summary;
const fail = [];
if (body?.meta?.attribution !== "Data by CoinGecko API") fail.push("attribution missing");
if (!s || s.buy_count + s.sell_count !== s.count) fail.push("buy+sell != count");
if ((body?.meta?.source_endpoints || []).some((e) => e.status !== 200)) fail.push("an upstream call was not 200");
if (keyLike.test(raw)) fail.push("key-like string found");
if (fail.length) { console.error("REJECTED:", fail.join("; ")); process.exit(1); }

const day = String(body.meta.fetched_at).slice(0, 10);
fs.writeFileSync(path.join(__dirname, "wallet-demo.json"), raw);
fs.mkdirSync(path.join(__dirname, "..", "receipts"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "receipts", `scan-wallet-${day}.json`), raw);
console.log(`saved snapshot ${body.meta.fetched_at}: ${s.count} trades, attribution OK`);
