// Long Tail shared proxy - engine contract /v1 (frozen 8 Dec 2026)
//
// Input:  GET /v1/token/:network/:address  (network default "solana")
// Output: JSON snapshot { data, verdict, evidence, meta }
// Added 8 Dec (additive): data.top_traders on /v1/token (beta evidence, verdict unchanged);
//         GET /v1/wallet/:network/:address -> { data:{wallet,network,balances,pnl,trades}, meta }
//         trades.rows = 20 newest, trades.summary = count/volume/window over ALL returned trades.
// Rules:  additive-only evolution. Fields may be added, never renamed or removed.
//         Clients code against this contract; the two entries never break each other.
//
// Security invariants:
//   - The CoinGecko API key lives ONLY in server env. It is never sent to a client.
//   - Every response is a timestamped snapshot.
//   - Beta fields (gt_score, holders) produce a RANGE + reasons, never a single score.
//   - "unknown" honeypot status never improves a verdict.
//   - mint_authority / freeze_authority are the STRINGS "yes"/"no" - compared literally.
//   - is_nsfw=true tokens are filtered out of any public feed surface.

export const CONTRACT_VERSION = "v1";
export const DEFAULT_NETWORK = "solana";

// Issuer-backed stablecoins, matched by exact mint. Their issuers keep mint / freeze authority
// by design, so it is still shown but not scored as a red flag. They can never be "clear".
const ISSUER_STABLECOINS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);
export const isIssuerStablecoin = (network, address) => network === "solana" && ISSUER_STABLECOINS.has(address);

// CoinGecko lists pools by activity. Some pair a real token with a fake one and report a reserve
// in the billions with almost no trading. Skip those and use the first believable pool.
export function pickTopPool(items) {
  return items.find((p) => {
    const reserve = num(p?.attributes?.reserve_in_usd);
    if (reserve === null) return false;
    const volume = num(p.attributes.volume_usd?.h24) ?? 0;
    return reserve < 100_000_000 || volume >= reserve * 0.01;
  }) || null;
}

// ---------- helpers ----------

const sure = (v) => typeof v === "string" && v.length > 0;

function nowIso() {
  return new Date().toISOString();
}

// Trim + clamp a number; returns null for unusable input.
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// ---------- field extractors (CoinGecko token info attributes) ----------

function triState(v) {
  // CoinGecko returns the STRINGS "yes"/"no", sometimes null. null/other = unknown.
  if (v === "yes") return "live";
  if (v === "no") return "off";
  return "unknown";
}

function extractAuthorities(a = {}) {
  // NOTE: values are the strings "yes"/"no" (sometimes null). "no" is truthy in JS -
  // compare literally, never truthy-check.
  // null/unknown is reported as unknown, never as "off".
  return {
    mint_authority: a.mint_authority === "yes",
    freeze_authority: a.freeze_authority === "yes",
    mint_authority_state: triState(a.mint_authority),
    freeze_authority_state: triState(a.freeze_authority),
  };
}

function extractBetaFlags(a = {}) {
  return {
    is_honeypot: a.is_honeypot === true ? "honeypot" : a.is_honeypot === false ? "clear" : "unknown",
    is_nsfw: a.is_nsfw === true,
    gt_score: num(a.gt_score),
  };
}

// ---------- verdict engine (v1) ----------
// Verdict is a range with reasons, built ONLY from non-beta security primitives
// plus clearly-labelled beta evidence. Beta evidence can raise caution, never
// lower it, and never converts "unknown" into "clear".

export function buildVerdict({ authorities, beta, holders = null, pools = null, liquidity = null, issuerStablecoin = false }) {
  const reasons = [];
  let danger = 0; // 0-100 scale midpoint accumulator
  let confidence = "high"; // medium = unknown data, or beta holder data that added points

  let unknownCaution = false; // any unknown evidence caps the best band at caution
  if (issuerStablecoin) {
    unknownCaution = true;
    if (authorities.mint_authority) reasons.push("Mint authority is live: expected for an issuer-backed stablecoin.");
    if (authorities.freeze_authority) reasons.push("Freeze authority is live: the issuer can freeze tokens, expected for this stablecoin.");
  }
  if (authorities.mint_authority && !issuerStablecoin) {
    danger += 30;
    reasons.push("Mint authority is live: supply can still be inflated.");
  } else if (authorities.mint_authority_state === "unknown") {
    unknownCaution = true;
    reasons.push("Mint authority status unknown - not counted as off.");
    confidence = "medium";
  }
  if (authorities.freeze_authority && !issuerStablecoin) {
    danger += 30;
    reasons.push("Freeze authority is live: your tokens can be frozen.");
  } else if (authorities.freeze_authority_state === "unknown") {
    unknownCaution = true;
    reasons.push("Freeze authority status unknown - not counted as off.");
    confidence = "medium";
  }
  if (beta.is_honeypot === "honeypot") {
    danger += 40;
    reasons.push("Flagged as honeypot by CoinGecko.");
  } else if (beta.is_honeypot === "unknown") {
    danger += 10;
    unknownCaution = true;
    reasons.push("Honeypot status unknown - treated as caution, not as safe.");
    confidence = "medium";
  }

  // Holder concentration (BETA field -> range + explicit caveat)
  if (holders && holders.count !== 0 && Number.isFinite(holders.top10NonLpPercent)) {
    const pct = holders.top10NonLpPercent;
    if (pct >= 50) {
      danger += 30;
      reasons.push(`Top-10 non-LP holders control ${pct.toFixed(1)}% (holders data is beta - could shift).`);
      confidence = "medium";
    } else if (pct >= 30) {
      danger += 15;
      reasons.push(`Top-10 non-LP holders control ${pct.toFixed(1)}% (beta data).`);
      confidence = "medium";
    } else {
      reasons.push(`Top-10 non-LP holders control ${pct.toFixed(1)}% (beta data).`);
    }
  } else {
    unknownCaution = true;
    reasons.push("Top-holder data unavailable - not counted as safe.");
    confidence = "medium";
  }

  // Liquidity context from the pools sample
  if (liquidity && Number.isFinite(liquidity.usd)) {
    if (liquidity.usd < 50000) {
      danger += 15;
      reasons.push(`Thin liquidity: top pool reserve ~$${Math.round(liquidity.usd).toLocaleString("en-US")} - exit slippage risk.`);
    } else {
      reasons.push(`Top pool reserve ~$${Math.round(liquidity.usd).toLocaleString("en-US")}.`);
    }
  }

  if (pools && Number.isFinite(pools.count) && pools.count === 0) {
    danger += 10;
    unknownCaution = true;
    reasons.push("No pools found for this token in the sample.");
  } else if (!liquidity || !Number.isFinite(liquidity.usd)) {
    unknownCaution = true;
    reasons.push("Pool reserve unavailable - not counted as safe.");
    confidence = "medium";
  }

  danger = Math.max(0, Math.min(100, danger));
  if (unknownCaution && danger < 30) danger = 30; // unknown never exits as "clear"
  const band = danger >= 60 ? "danger" : danger >= 30 ? "caution" : "clear";
  const range =
    band === "danger" ? [Math.max(50, danger - 10), Math.min(100, danger + 10)]
    : band === "caution" ? [Math.max(20, danger - 10), Math.min(60, danger + 10)]
    : [0, 30];

  return {
    band, // "clear" | "caution" | "danger"
    range, // [low, high] score band, never a single number
    reasons, // plain-language evidence lines
    confidence, // "medium" = unknown data, or beta holder data that added points
  };
}

// ---------- snapshot builder ----------

export function snapshot({ data, verdict, meta = {} }) {
  return {
    data,
    verdict,
    meta: {
      ...meta,
      contract_version: CONTRACT_VERSION,
      fetched_at: nowIso(),
      attribution: "Data by CoinGecko API",
    },
  };
}

export { sure, num, extractAuthorities, extractBetaFlags, nowIso };
