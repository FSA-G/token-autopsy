# Token Autopsy

**Know what you're buying.** A forensic risk report for long-tail Solana tokens.

- Live app: https://lt.43-163-8-208.sslip.io/autopsy/
- Demo video (0:52): https://x.com/fsagonx/status/2131765957517549894
- Recording mode (frozen demo numbers): https://lt.43-163-8-208.sslip.io/autopsy/?frozen=1
- Track: Analytics, Data & Media

Data by CoinGecko API.

![Token Autopsy: CAUTION verdict for Pippin with reasons, watchlist and demo wallet](docs/screenshots/01-autopsy-pippin-dark.png)

## What it does

1. **Token autopsy.** Paste a Solana token address and press *Run autopsy*.
   You get a verdict band (LOW RISK / CAUTION / DANGER), a score **range**
   (never a single number), the reasons behind it, a confidence level, and the
   time the data was fetched.
2. **What this means.** One plain sentence and two small charts under each
   verdict: how much profit the top traders have already booked compared with what the
   top pool holds today, and who holds the supply. It is beta data shown as
   context. It never changes the score. Booked profit can be overstated when a
   wallet sells tokens it received by transfer instead of buying them.
3. **Share.** *Copy link* gives a link that opens a fresh scan of that token
   (`?token=<address>`). *Post on X* opens a draft you can edit. *Save image*
   makes a picture card in your browser. Nothing is posted for you.
4. **Watchlist.** Every token you scan is saved in this browser only
   (no account, no server-side storage).
5. **Demo wallet panel.** A public, active Solana wallet
   (`4cV4JriETMfM9g68Kd6ZBsWEP8N7V9nz9h3MHC4v9u3N`) shown as a worked example:
   positions, portfolio value, lifetime realized and unrealized PnL, buy/sell
   counts and trade volume.

![What this means: top traders booked $74.0M in profit while the top pool holds $2.2M, with share buttons](docs/screenshots/04-insight-and-share.png)

| Watchlist and demo wallet | Mobile, light mode |
|---|---|
| ![Watchlist with Bonk and Pippin, demo wallet panel](docs/screenshots/02-watchlist-and-demo-wallet-dark.png) | ![Mobile layout in light mode](docs/screenshots/03-mobile-light.png) |

The "What this means" picture is a live scan from 13 Dec 2026 (UTC) and matches
receipt `autopsy-web/receipts/scan-pippin-2026-12-13.json`. The other screenshots
were taken in recording mode (`?frozen=1`) on 10 Dec 2026, before that panel was
added. Their Pippin verdict matches `autopsy-web/receipts/scan-pippin-2026-12-10.json`.

## How CoinGecko API is used

Every number in the app comes from the CoinGecko Pro API, **on-chain (GeckoTerminal)
endpoints**. The browser never calls CoinGecko directly: it calls our small proxy
(`proxy/`), which adds the API key on the server and calls these endpoints.

**Token autopsy:** `GET /v1/token/solana/{address}`

| CoinGecko endpoint | What we use it for |
|---|---|
| `/onchain/networks/{network}/tokens/{address}/info` | Mint authority, freeze authority, honeypot flag, NSFW flag, name, symbol, decimals, price. These drive the security part of the verdict. |
| `/onchain/networks/{network}/tokens/{address}/top_holders?holders=10` | Top-10 holder share (beta). We subtract holders labelled LP or locked and score the remaining concentration. |
| `/onchain/networks/{network}/tokens/{address}/pools` | Number of pools and the top pool's `reserve_in_usd`. The top pool is the first one in CoinGecko's order. We skip pools that report $100M or more with under 10% of it traded in 24 hours, because some pair a real token with a fake one. If that skips every pool, we ask again sorted by 24-hour volume. No pools or a thin pool adds risk. |
| `/onchain/networks/{network}/tokens/{address}/top_traders?traders=10` | Top traders (beta). We add up the realized profit of the five most profitable traders and compare it with the top pool. Context only: it does **not** change the verdict. |

**Demo wallet panel:** `GET /v1/wallet/solana/{address}`

| CoinGecko endpoint | What we use it for |
|---|---|
| `/onchain/wallets/{address}/balances?networks={network}` | Positions and portfolio value. |
| `/onchain/wallets/{address}/pnl?networks={network}` | Lifetime realized and unrealized PnL, plus per-token stats. |
| `/onchain/networks/{network}/wallets/{address}/trades?per_page=300` | Recent trades (the API window is up to 7 days; we read up to 3 pages with the cursor). Buy/sell counts and volume are summed over all fetched rows; the 20 latest rows are shown. |

How the proxy treats the API:

- **The key stays on the server.** `COINGECKO_API_KEY` is read from server
  environment only and sent as a request header to CoinGecko. It is never sent
  to the browser, written to logs, or stored in this repo.
- **5-minute cache** for the token `/info` call and for the whole wallet result.
  A response built from cached data carries `meta.from_cache: true`. Holders,
  pools and traders are fetched on every scan.
- A **rate limit** per client, and a **circuit breaker** that pauses upstream
  calls after repeated failures.
- **Receipts.** Each upstream call is logged with endpoint, parameters, HTTP
  status and fetch time (no key, no response bodies). Every response the page
  shows carries `fetched_at` and the attribution "Data by CoinGecko API".
  Wallet responses also list their `source_endpoints`.

## How Solana is used

Token Autopsy is a **read-only analysis tool for Solana mainnet**:

- **Input is a Solana address.** The page validates it as base58
  (32 to 44 characters) before any request and shows
  "Invalid Solana token address." otherwise.
- **SPL token security on-chain.** The verdict reads the token's on-chain mint
  authority and freeze authority (can someone still print more tokens or
  freeze your balance?), plus the honeypot flag.
- **On-chain holder distribution.** Top-10 holders of the SPL token, with
  liquidity-pool and locked accounts removed.
- **Solana DEX liquidity.** The token's pools on Solana DEXes and the USD
  reserve of the top pool.
- **On-chain wallet activity.** The demo panel shows a real public Solana
  wallet: its token balances, lifetime PnL and its recent swaps on Solana DEXes.

What it does **not** do: Token Autopsy does not connect to a wallet, does not ask
for any signature, and never moves funds. You only paste public addresses.

## How this differs from ScanFirst

We also built [ScanFirst](https://github.com/FSA-G/scanfirst), a separate entry in
the Seeker Mobile Apps track. They are two products for two different jobs:

| | Token Autopsy (this repo) | ScanFirst |
|---|---|---|
| What it is | Web risk report | Native Android app |
| The job | Read the evidence behind a token's risk and look into a public wallet | Check a token, then buy it with guards, on the phone |
| Wallet | Never connects, read-only | Connects and signs with Mobile Wallet Adapter |
| Only here | Wallet positions, PnL and trades | Jupiter quote, price impact and sell-back checks, signing and sending |

What they share: the small data proxy in `proxy/` and its scoring rules. Each repo
carries its own copy, so each one runs on its own.

## How the score works

The verdict is computed on the server (`buildVerdict` in
`proxy/src/contract-v1.js`), so this page and the ScanFirst mobile app show
the same verdict for the same token. Each signal adds risk points (0–100):

| Signal | Risk points |
|---|---|
| Mint authority live | +30 |
| Freeze authority live | +30 |
| Flagged as honeypot | +40 |
| Honeypot status unknown | +10, and the token can never be LOW RISK |
| Mint or freeze status unknown | the token can never be LOW RISK |
| Top-10 non-LP holders ≥ 50% (beta) | +30 |
| Top-10 non-LP holders 30–50% (beta) | +15 |
| Top pool reserve under $50,000 | +15 |
| No pools found | +10, and the token can never be LOW RISK |
| Holder list or pool reserve unavailable | the token can never be LOW RISK |

USDC and USDT are the one exception. Their issuers keep mint and freeze authority
by design, so for these two exact mint addresses the page still lists both
authorities but adds no points for them. They can never be LOW RISK.

Bands: under 30 = **LOW RISK** (range 0–30), 30–59 = **CAUTION**,
60+ = **DANGER**. When something is unknown, the total is raised to at least 30.
The range shown is the points total ±10, so near a band's edge it can reach into
the next band (30 points is CAUTION, shown as 20–40). Confidence is *medium* when any
signal is unknown or when beta holder data added points, and *high* otherwise.

Rules we hold ourselves to:

- Every score is a range plus reasons. Fields that CoinGecko marks beta are labelled beta.
- Authority fields are read as the strings `"yes"` / `"no"`, never as truthy values.
- "Unknown" is never treated as safe.
- Tokens flagged NSFW get a FILTERED verdict with no details.
- Holder concentration is our own derived figure (top-10 minus holders labelled
  LP or locked), not the raw CoinGecko field. The page says so.

**Worked example.** Pippin (`Dfh5DzRgSvvCFDoYc2ciTkMrbDfRKybA4SoFbPmApump`):

| Receipt | Verdict | Reasons |
|---|---|---|
| `scan-pippin-2026-12-08.json` (12:39 UTC) | CAUTION 30–50, medium confidence | honeypot unknown (+10), top-10 non-LP holders 58.3% (+30), top pool reserve ~$2,354,081 |
| `scan-pippin-2026-12-10.json` (06:31 UTC) | CAUTION 30–50, medium confidence | honeypot unknown (+10), top-10 non-LP holders 58.1% (+30), top pool reserve ~$2,323,747 |

40 points, so CAUTION with range 30–50. Live scans can differ as the market moves.

## Demo wallet figures

The live panel reads `GET /v1/wallet/solana/{address}`, so its numbers change
as the wallet trades. For the demo video we use a frozen snapshot
(`?frozen=1`), identical to `autopsy-web/receipts/scan-wallet-2026-12-09.json`:

| Figure | Value |
|---|---|
| Positions / portfolio | 8 / $5,656.77 |
| Trades | 135 (91 buys, 44 sells) |
| Trade volume | $38,739.53 (6 Dec 16:24 – 9 Dec 01:38 UTC) |
| Realized PnL (whole wallet history) | $8,021.90 |
| Unrealized PnL | -$789.73 |
| Fetched | 2026-12-09 11:16:28 UTC |

Lifetime PnL covers the whole wallet history. It is not the sum of the
positions shown on screen.

## Architecture

```
Browser (static HTML + JS, autopsy-web/)
   |  GET /v1/token/solana/{address}
   |  GET /v1/wallet/solana/{address}
   v
Proxy (proxy/, Node 20, no dependencies)
   |  cache, rate limit, circuit breaker, receipts, verdict
   |  API key added here, server side only
   v
CoinGecko Pro API  (pro-api.coingecko.com/api/v3, /onchain/...)
```

- The page is plain static files (`index.html`, `app.js`). No build step,
  no framework, no third-party scripts or web fonts.
- The browser only talks to the `/v1` proxy. **No CoinGecko key exists in the
  page, the browser, or this repo.**
- All page text is written with `textContent`. The code uses no `innerHTML`,
  so token names from the API cannot inject markup.
- If the wallet route does not answer, the panel falls back to the saved
  snapshot and says so on screen.

## Repository layout

```
.env.example            all proxy settings, no real values
autopsy-web/
  index.html, app.js    the app (static)
  og.png                preview picture for shared links
  data/wallet-demo.json frozen demo wallet snapshot (recording mode)
  data/fetch-wallet-demo.mjs  refreshes the snapshot through your proxy
  receipts/             saved scan results quoted in this README
proxy/
  src/server.js         HTTP proxy: routes, cache, rate limit, breaker, receipts
  src/contract-v1.js    response contract and buildVerdict (the live score)
  src/selftest.js       checks your key against the token endpoints
engine/
  score-v1.js           shared helpers (safeBuyCap) and an offline reference scorer
docs/screenshots/       images used above
```

## Setup (self-host)

Requirements: Node.js 20+, a CoinGecko Pro API key, and any web server that can
reverse proxy (the example uses Caddy).

1. **Configure the proxy.** Copy `.env.example` to `proxy/.env` and fill in
   `COINGECKO_API_KEY`, or set the same names as server environment variables.
   Never commit `proxy/.env` (it is in `.gitignore`).
   `CLIENT_TOKENS` is optional: leave it empty to accept all clients, or set a
   comma-separated list of your own random strings (these are *not* CoinGecko keys).
2. **Check your key.**
   ```
   cd proxy
   npm run selftest
   ```
3. **Start the proxy.** It has no npm dependencies.
   ```
   cd proxy
   npm start          # listens on PORT, default 8787
   curl http://127.0.0.1:8787/healthz
   ```
4. **Serve the page from the same origin as the proxy.** The page calls
   `/v1/...` on its own origin by default. Example `Caddyfile`:
   ```
   your.domain.example {
       handle_path /autopsy/* {
           root * /path/to/token-autopsy/autopsy-web
           file_server
       }
       handle {
           reverse_proxy 127.0.0.1:8787
       }
   }
   ```
   Then open `https://your.domain.example/autopsy/` (add `?frozen=1` for the
   frozen demo wallet).
5. **Optional settings in the browser console:**
   ```js
   localStorage.setItem("autopsy_proxy", "https://your-proxy.example")  // proxy on another URL
   localStorage.setItem("autopsy_client_token", "<one of your CLIENT_TOKENS>")
   ```
   The proxy sends no CORS headers, so a proxy on another origin needs your web
   server to add them. Same-origin (step 4) is simplest.
6. **Optional: refresh the demo wallet snapshot.**
   ```
   cd autopsy-web
   AUTOPSY_CLIENT_TOKEN=<token, if set> node data/fetch-wallet-demo.mjs https://your.domain.example
   ```
   It writes `data/wallet-demo.json` and a new receipt, and refuses to save if
   attribution is missing, buy + sell counts do not add up, any upstream call
   failed, or anything that looks like an API key appears in the output.

## Security notes

- `COINGECKO_API_KEY` lives only in server environment (`proxy/.env` or the
  host's env). It is never in the page, the browser, logs, receipts or git.
- `.gitignore` excludes `.env*` (except `.env.example`), key files, runtime
  receipts in `proxy/receipts/` and logs.
- `proxy/src/server.js` and `selftest.js` contain the *name* of CoinGecko's
  API key header, which is required to call the API. No key value is in the code.
- The page renders API text with `textContent` only.

## Data and attribution

All market and on-chain data: **Data by CoinGecko API**, shown under every
data view in the app. Every number quoted in this README has a saved receipt
(endpoint, fetch time and the response the page used) in
`autopsy-web/receipts/`.

## License

Apache License 2.0, the same license as our ScanFirst entry. See [LICENSE](LICENSE).
CoinGecko data shown by the app stays subject to CoinGecko's API terms.
