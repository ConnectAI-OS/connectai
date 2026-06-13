// License verification: PASETO v4.public verify against the bundled trust
// bundle, plus claim-shape validation. Pure and I/O-free — only node:crypto via
// ./paseto-v4. This is what makes the air-gap "no phone home" guarantee
// structural: there is nothing here that could reach the network.
//
// Verify is signature + shape only. Expiry / grace / tier enforcement is a
// separate state concern (see ./state) — a signed-but-expired token verifies
// here and is handled by the state machine.

import { verifyV4Public, base64UrlDecode } from "./paseto-v4.js";
import { resolveTrustedKey, trustedKids, type TrustBundle } from "./trust-bundle.js";
import { isLicenseTier, type LicenseClaims } from "./types.js";

export type LicenseVerifyResult =
  | { ok: true; claims: LicenseClaims; raw: string; kid: string | null }
  | { ok: false; reason: LicenseVerifyError };

export type LicenseVerifyError =
  | "missing_token"
  | "untrusted_kid" // footer names a kid we do not trust, or no trusted key verifies it
  | "bad_signature"
  | "malformed"
  | "bad_claims"; // verified bytes are not a well-formed license claim set

/** Footer is an authenticated JSON object; we read an optional `kid` from it. */
function readFooterKid(footer: string): string | null {
  if (!footer) return null;
  try {
    const parsed = JSON.parse(footer);
    if (parsed && typeof parsed === "object" && typeof parsed.kid === "string") return parsed.kid;
  } catch {
    /* non-JSON footer -> no kid */
  }
  return null;
}

/**
 * Verify a self-host license token against a trust bundle.
 *
 * Key selection: if the (authenticated) footer carries a `kid`, only that
 * trusted key is tried — a kid not in the bundle is `untrusted_kid`. If the
 * footer omits a kid, every trusted key is tried. The footer is part of the
 * PASETO pre-auth encoding, so a `kid` cannot be swapped without breaking the
 * signature.
 */
export function verifyLicenseToken(token: string | null | undefined, bundle: TrustBundle): LicenseVerifyResult {
  if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "missing_token" };

  // Peek the footer (last segment) to find a kid for key selection. This is a
  // hint only; the signature check below is what authenticates it.
  const segments = token.split(".");
  let footerKid: string | null = null;
  if (segments.length === 4) {
    const decoded = base64UrlDecode(segments[3]);
    if (decoded) footerKid = readFooterKid(decoded.toString("utf8"));
  }

  const candidateKids = footerKid !== null ? [footerKid] : trustedKids(bundle);
  if (candidateKids.length === 0) {
    // No kid and an empty bundle, or a kid we don't trust.
    return { ok: false, reason: "untrusted_kid" };
  }

  let sawValidStructure = false;
  for (const kid of candidateKids) {
    const key = resolveTrustedKey(bundle, kid);
    if (!key) {
      // footerKid named an unknown/malformed key.
      if (footerKid !== null) return { ok: false, reason: "untrusted_kid" };
      continue;
    }
    const result = verifyV4Public(token, key);
    if (result.ok) {
      const claims = parseClaims(result.payload);
      if (!claims) return { ok: false, reason: "bad_claims" };
      return { ok: true, claims, raw: token, kid: footerKid };
    }
    if (result.reason === "malformed" || result.reason === "wrong_header" || result.reason === "bad_base64" || result.reason === "too_short") {
      return { ok: false, reason: "malformed" };
    }
    sawValidStructure = true; // structurally fine, signature didn't match this key
  }

  // Structure was fine but no trusted key verified it.
  return { ok: false, reason: sawValidStructure ? "bad_signature" : "untrusted_kid" };
}

/** Validate the decoded payload is a well-formed license claim set. */
function parseClaims(payload: string): LicenseClaims | null {
  let obj: unknown;
  try {
    obj = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const c = obj as Record<string, unknown>;
  if (typeof c.lic !== "string") return null;
  if (!isLicenseTier(c.tier)) return null;
  if (typeof c.iat !== "string" || typeof c.exp !== "string") return null;
  if (c.grace_days !== undefined && (typeof c.grace_days !== "number" || c.grace_days < 0)) return null;
  if (c.hard_stop !== undefined && typeof c.hard_stop !== "boolean") return null;
  return obj as LicenseClaims;
}
