# Engine

`score-v1.js` holds pure functions with no API key and no network calls.

- `safeBuyCap({ reserveUsd, solPriceUsd, maxImpactPct })` estimates the
  largest buy that keeps price impact under `maxImpactPct` (default 1%):
  `capUsd = reserveUsd × (maxImpactPct / 100) × 0.5`. The 0.5 factor is a
  safety margin because the API reserve is an estimate. It is always labelled
  an estimate; a live swap quote decides. `reserveUsd` comes from
  `data.liquidity.usd` of `GET /v1/token/{network}/{address}`.
  Invalid input (zero or negative reserve, bad percentage) returns `null`.
- `scoreToken(input)` is the offline reference scorer used while designing the
  rules. **The live verdict shown in the app comes from `buildVerdict()` in
  `proxy/src/contract-v1.js`**, described in the main README.
- `parseAuthority(v)` reads CoinGecko authority fields, which are the strings
  `"yes"` / `"no"`, not booleans. Anything else is `null` (unknown).

Rules both scorers follow: output is a range plus reasons; beta fields are
labelled beta; "unknown" is never counted as safe; NSFW tokens are filtered.
