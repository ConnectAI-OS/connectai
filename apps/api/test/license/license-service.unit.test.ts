// CON-34 PR2: the apps/api license service glue (verifyAndProjectLicense +
// buildLicenseView). Pure, no DB: mints real tokens with the @connectai/license
// issuer test kit and asserts the projection + the console-facing view.
//
// The crypto verify itself and the ACTIVE/GRACE/DEGRADED machine are exhaustively
// tested in @connectai/license (verify.test.ts / state.test.ts / airgap.test.ts).
// Here we test only what apps/api adds: claim -> column projection, the verify
// error passthrough, and the view shape the console renders.
//
// No em dashes (CLAUDE.md).

import { describe, it, expect } from "vitest";
import {
  generateIssuerKeypair,
  mintLicense,
  baseClaims,
  iso,
} from "@connectai/license/issuer.testkit.js";
import type { TrustBundle } from "@connectai/license";
import {
  verifyAndProjectLicense,
  buildLicenseView,
} from "../../src/application/services/license/license-service.js";

const KID = "k1";
const DAY = 86_400_000;
const T0 = 1_700_000_000_000;

function setup() {
  const issuer = generateIssuerKeypair();
  const bundle: TrustBundle = { [KID]: issuer.publicKeyRaw };
  return { issuer, bundle };
}

describe("verifyAndProjectLicense", () => {
  it("verifies a signed token and projects its claims to columns", () => {
    const { issuer, bundle } = setup();
    const claims = baseClaims({
      lic: "abc-123",
      tier: "connected_selfhost",
      iat: iso(T0),
      nbf: iso(T0 - DAY),
      exp: iso(T0 + 365 * DAY),
      grace_days: 14,
    });
    const token = mintLicense(claims, issuer.privateKey, KID);

    const result = verifyAndProjectLicense(token, bundle);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const p = result.projection;
    expect(p.licenseId).toBe("abc-123");
    expect(p.tier).toBe("connected_selfhost");
    expect(p.issuedAt.getTime()).toBe(T0);
    expect(p.notBefore?.getTime()).toBe(T0 - DAY);
    expect(p.expiresAt.getTime()).toBe(T0 + 365 * DAY);
    expect(p.graceDays).toBe(14);
    expect(p.rawToken).toBe(token);
  });

  it("defaults graceDays to the package default when the claim omits it", () => {
    const { issuer, bundle } = setup();
    const claims = baseClaims({ grace_days: undefined });
    const token = mintLicense(claims, issuer.privateKey, KID);
    const result = verifyAndProjectLicense(token, bundle);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.projection.graceDays).toBe(30); // DEFAULT_GRACE_DAYS
  });

  it("passes through a verify error for an untrusted key (nothing to project)", () => {
    const { issuer } = setup();
    const token = mintLicense(baseClaims(), issuer.privateKey, KID);
    // Verify against an EMPTY bundle: the kid is not trusted.
    const result = verifyAndProjectLicense(token, {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("untrusted_kid");
  });

  it("rejects a tampered token as a bad signature", () => {
    const { issuer, bundle } = setup();
    const token = mintLicense(baseClaims(), issuer.privateKey, KID);
    // Flip a character in the payload segment.
    const segs = token.split(".");
    segs[2] = segs[2].slice(0, -2) + (segs[2].endsWith("AA") ? "BB" : "AA");
    const tampered = segs.join(".");
    const result = verifyAndProjectLicense(tampered, bundle);
    expect(result.ok).toBe(false);
  });

  it("rejects a missing token", () => {
    const result = verifyAndProjectLicense("", {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing_token");
  });
});

describe("buildLicenseView", () => {
  const activeClaims = baseClaims({
    tier: "connected_selfhost",
    iat: iso(T0),
    exp: iso(T0 + 100 * DAY),
    grace_days: 30,
    limits: { max_workspaces: 5, max_seats: 25, max_connectors: 10 },
    features: ["offline_license", "premium_connectors"],
  });

  it("renders an ACTIVE view: writes allowed, no banner, claims projected", () => {
    const view = buildLicenseView({ claims: activeClaims, nowMs: T0 + 10 * DAY, armed: true });
    expect(view.present).toBe(true);
    expect(view.armed).toBe(true);
    expect(view.status).toBe("active");
    expect(view.writes).toBe("allow");
    expect(view.banner).toBeNull();
    expect(view.tier).toBe("connected_selfhost");
    expect(view.limits).toEqual({ max_workspaces: 5, max_seats: 25, max_connectors: 10 });
    expect(view.features).toEqual(["offline_license", "premium_connectors"]);
  });

  it("renders a GRACE view after expiry: writes still allowed, banner present", () => {
    const view = buildLicenseView({ claims: activeClaims, nowMs: T0 + 110 * DAY, armed: true });
    expect(view.status).toBe("grace");
    expect(view.writes).toBe("allow");
    expect(view.banner).toBeTruthy();
    expect(view.graceDaysRemaining).toBeGreaterThan(0);
  });

  it("renders a DEGRADED view after grace: writes blocked, reads still implied", () => {
    const view = buildLicenseView({ claims: activeClaims, nowMs: T0 + 200 * DAY, armed: true });
    expect(view.status).toBe("degraded");
    expect(view.writes).toBe("block");
    expect(view.banner).toBeTruthy();
  });

  it("respects the clock high-water-mark: a rolled-back now cannot un-expire", () => {
    // now says still-active, but the persisted high-water-mark is past grace.
    const view = buildLicenseView({
      claims: activeClaims,
      nowMs: T0 + 10 * DAY,
      highWaterMarkMs: T0 + 200 * DAY,
      armed: true,
    });
    expect(view.status).toBe("degraded");
    expect(view.writes).toBe("block");
  });

  it("renders an UNLICENSED view for absent claims (fresh box)", () => {
    const view = buildLicenseView({ claims: null, nowMs: T0, armed: true });
    expect(view.present).toBe(false);
    expect(view.status).toBe("unlicensed");
    expect(view.writes).toBe("block");
    expect(view.banner).toBeTruthy();
    expect(view.tier).toBeNull();
  });
});
