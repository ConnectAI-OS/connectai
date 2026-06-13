import { describe, it, expect } from "vitest";
import { verifyLicenseToken } from "./verify.js";
import type { TrustBundle } from "./trust-bundle.js";
import { generateIssuerKeypair, mintLicense, baseClaims, base64UrlEncode } from "./issuer.testkit.js";
import { signV4Public } from "./paseto-v4.js";

describe("verifyLicenseToken", () => {
  const issuer = generateIssuerKeypair();
  const bundle: TrustBundle = { k1: issuer.publicKeyRaw };

  it("verifies a token signed by a trusted key (kid in footer)", () => {
    const token = mintLicense(baseClaims(), issuer.privateKey, "k1");
    const res = verifyLicenseToken(token, bundle);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.claims.tier).toBe("connected_selfhost");
      expect(res.kid).toBe("k1");
    }
  });

  it("rejects a missing/empty token", () => {
    expect(verifyLicenseToken(null, bundle)).toMatchObject({ ok: false, reason: "missing_token" });
    expect(verifyLicenseToken("", bundle)).toMatchObject({ ok: false, reason: "missing_token" });
  });

  it("rejects a token whose kid is not in the trust bundle (untrusted kid)", () => {
    const token = mintLicense(baseClaims(), issuer.privateKey, "rotated-out");
    const res = verifyLicenseToken(token, bundle);
    expect(res).toMatchObject({ ok: false, reason: "untrusted_kid" });
  });

  it("rejects a token signed by an untrusted issuer (right kid, wrong key)", () => {
    const attacker = generateIssuerKeypair();
    const token = mintLicense(baseClaims(), attacker.privateKey, "k1");
    const res = verifyLicenseToken(token, bundle);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("bad_signature");
  });

  it("rejects an empty trust bundle (fail-closed: trusts nothing)", () => {
    const token = mintLicense(baseClaims(), issuer.privateKey, "k1");
    expect(verifyLicenseToken(token, {})).toMatchObject({ ok: false, reason: "untrusted_kid" });
  });

  it("rejects verified bytes that are not a well-formed claim set", () => {
    // mint over a non-claims JSON payload
    const token = mintLicense({ not: "a license" } as never, issuer.privateKey, "k1");
    const res = verifyLicenseToken(token, bundle);
    expect(res).toMatchObject({ ok: false, reason: "bad_claims" });
  });

  it("rejects an unknown tier string (enum is a closed contract)", () => {
    const token = mintLicense(baseClaims({ tier: "enterprise" as never }), issuer.privateKey, "k1");
    expect(verifyLicenseToken(token, bundle)).toMatchObject({ ok: false, reason: "bad_claims" });
  });

  it("falls back to trying all trusted keys when the footer omits a kid", () => {
    // A footer-less token signed by the trusted key must still verify by trying
    // every key in the bundle (only the matching one succeeds).
    const other = generateIssuerKeypair();
    const twoKeys: TrustBundle = { a: other.publicKeyRaw, b: issuer.publicKeyRaw };
    const noFooter = signV4Public(JSON.stringify(baseClaims()), issuer.privateKey);
    const res = verifyLicenseToken(noFooter, twoKeys);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.kid).toBeNull();
  });

  it("rejects a footer-less token when no trusted key matches", () => {
    const attacker = generateIssuerKeypair();
    const noFooter = signV4Public(JSON.stringify(baseClaims()), attacker.privateKey);
    expect(verifyLicenseToken(noFooter, bundle)).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("rejects a tampered footer kid pointing at a trusted key", () => {
    const token = mintLicense(baseClaims(), issuer.privateKey, "k1");
    const parts = token.split(".");
    parts[3] = base64UrlEncode(Buffer.from(JSON.stringify({ kid: "k1", x: "tampered" })));
    expect(verifyLicenseToken(parts.join("."), bundle).ok).toBe(false);
  });
});
