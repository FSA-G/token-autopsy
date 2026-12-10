// Engine scoring v1: pure functions, no API key here.
// Follows the rules in AUDIT-CONTRACT.md.
// Note: the live verdict shown by Token Autopsy and ScanFirst is computed by
// buildVerdict() in proxy/src/contract-v1.js. This file keeps the offline
// reference scorer and the shared safeBuyCap() estimate.

function parseAuthority(v) {
  // The API returns the strings "no" / "yes", not booleans.
  if (v === "no") return false;
  if (v === "yes") return true;
  return null; // unknown
}

function scoreToken(input) {
  // input: { mintAuthority, freezeAuthority, isHoneypot, isNsfw,
  //          top10Pct (beta|null), poolAgeDays, reserveUsd, gtScore (beta|null) }
  if (input.isNsfw === true) {
    return { filtered: true, reason: "nsfw: filtered, never shown publicly" };
  }
  let score = 10;
  const reasons = [];
  const betaNotes = [];

  const mint = parseAuthority(input.mintAuthority);
  const freeze = parseAuthority(input.freezeAuthority);
  if (mint === true) { score += 25; reasons.push("mint authority is live"); }
  if (freeze === true) { score += 25; reasons.push("freeze authority is live"); }
  if (mint === false && freeze === false) reasons.push("mint/freeze authority revoked");

  if (input.isHoneypot === true) { score += 40; reasons.push("honeypot detected"); }
  else if (input.isHoneypot === "unknown" || input.isHoneypot == null) {
    reasons.push("honeypot status unknown: not counted as safe");
  } else reasons.push("not a honeypot");

  if (typeof input.top10Pct === "number") {
    const add = Math.round(Math.min(20, (input.top10Pct / 100) * 20));
    score += add;
    reasons.push(`top-10 holders ${input.top10Pct}%`);
    betaNotes.push("holders data is beta and can shift");
  } else betaNotes.push("holders data not available");

  if (input.mintAuthority !== "yes" && input.mintAuthority !== "no") {
    reasons.push("mint authority status unknown: not counted as safe");
  }
  if (input.freezeAuthority !== "yes" && input.freezeAuthority !== "no") {
    reasons.push("freeze authority status unknown: not counted as safe");
  }

  if (typeof input.poolAgeDays === "number" && input.poolAgeDays < 7) {
    score += 10; reasons.push(`pool age ${input.poolAgeDays} days`);
  }
  if (typeof input.reserveUsd === "number" && input.reserveUsd < 50000) {
    score += 10; reasons.push(`reserve $${input.reserveUsd}`);
  }
  if (typeof input.gtScore === "number") {
    betaNotes.push(`GT score ${input.gtScore} (beta, context only)`);
  }

  score = Math.max(0, Math.min(100, score));
  const honeypotUnknown = input.isHoneypot === "unknown" || input.isHoneypot == null;
  if (honeypotUnknown && score < 40) score = 40; // F-01: unknown can never come out as "low risk"
  const spread = betaNotes.length ? 7 : 3;
  return {
    filtered: false,
    score,
    range: [Math.max(0, score - spread), Math.min(100, score + spread)],
    level: score >= 70 ? "high risk" : score >= 40 ? "caution" : "low risk",
    reasons,
    betaNotes,
    contractVersion: "v1",
  };
}

// Safe size (additive, does not change scoreToken): an estimated buy cap that
// keeps price impact under maxImpactPct (default 1%).
// Conservative formula: capUsd = reserveUsd * (maxImpactPct/100) * 0.5.
// The 0.5 factor is there because the API reserve is an estimate and a live
// quote (Jupiter) can be worse than theory. Always label it "estimate"; the
// live quote decides.
function safeBuyCap(input) {
  const r = Number(input && input.reserveUsd);
  const sol = Number(input && input.solPriceUsd);
  const pct = input && input.maxImpactPct != null ? Number(input.maxImpactPct) : 1;
  if (!Number.isFinite(r) || r <= 0) return null;
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return null;
  const capUsd = r * (pct / 100) * 0.5;
  const out = { capUsd, maxImpactPct: pct, estimate: true };
  if (Number.isFinite(sol) && sol > 0) out.capSol = capUsd / sol;
  return out;
}

// Pippin example (live figures from 8 Dec, see AUDIT-CONTRACT):
// top-10 69.55% (beta), mint/freeze "no", honeypot "unknown", GT 62.2.
if (typeof module !== "undefined") module.exports = { scoreToken, parseAuthority, safeBuyCap };
