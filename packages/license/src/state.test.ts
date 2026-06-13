import { describe, it, expect } from "vitest";
import { evaluateLicenseState } from "./state.js";
import { baseClaims, iso } from "./issuer.testkit.js";

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;

describe("evaluateLicenseState", () => {
  it("UNLICENSED when no license is present (reads still allowed)", () => {
    const s = evaluateLicenseState({ claims: null, nowMs: T0 });
    expect(s.status).toBe("unlicensed");
    expect(s.reads).toBe("allow");
    expect(s.writes).toBe("block");
  });

  it("ACTIVE before expiry, no banner", () => {
    const claims = baseClaims({ exp: iso(T0 + 10 * DAY) });
    const s = evaluateLicenseState({ claims, nowMs: T0 });
    expect(s.status).toBe("active");
    expect(s.writes).toBe("allow");
    expect(s.banner).toBeNull();
  });

  it("UNLICENSED when not yet valid (nbf in the future)", () => {
    const claims = baseClaims({ nbf: iso(T0 + 5 * DAY), exp: iso(T0 + 10 * DAY) });
    const s = evaluateLicenseState({ claims, nowMs: T0 });
    expect(s.status).toBe("unlicensed");
    expect(s.reason).toBe("not_yet_valid");
  });

  it("transitions ACTIVE -> GRACE -> DEGRADED across exp and exp+grace", () => {
    const exp = T0;
    const claims = baseClaims({ exp: iso(exp), grace_days: 30 });
    expect(evaluateLicenseState({ claims, nowMs: exp - DAY }).status).toBe("active");

    const grace = evaluateLicenseState({ claims, nowMs: exp + DAY });
    expect(grace.status).toBe("grace");
    expect(grace.writes).toBe("allow"); // full function on purpose
    expect(grace.graceDaysRemaining).toBe(29);

    const degraded = evaluateLicenseState({ claims, nowMs: exp + 31 * DAY });
    expect(degraded.status).toBe("degraded");
    expect(degraded.writes).toBe("block");
    expect(degraded.reads).toBe("allow"); // the load-bearing guarantee
  });

  it("uses the clock high-water-mark to defeat rollback", () => {
    const exp = T0;
    const claims = baseClaims({ exp: iso(exp), grace_days: 30 });
    // Wall clock rolled back to before expiry, but we have seen a later time.
    const s = evaluateLicenseState({ claims, nowMs: exp - 100 * DAY, highWaterMarkMs: exp + 40 * DAY });
    expect(s.status).toBe("degraded");
  });

  describe("hard_stop", () => {
    it("freezes at exp with no grace ONLY on the broker tier", () => {
      const exp = T0;
      const claims = baseClaims({ tier: "broker", hard_stop: true, exp: iso(exp), grace_days: 30 });
      const s = evaluateLicenseState({ claims, nowMs: exp + DAY });
      expect(s.status).toBe("frozen");
      expect(s.writes).toBe("block");
    });

    it("is INERT on sovereign tiers even when the claim is set (CTO condition 1)", () => {
      const exp = T0;
      for (const tier of ["sovereign_airgap", "connected_selfhost"] as const) {
        const claims = baseClaims({ tier, hard_stop: true, exp: iso(exp), grace_days: 30 });
        const s = evaluateLicenseState({ claims, nowMs: exp + DAY });
        expect(s.status).toBe("grace"); // graceful, NOT frozen
        expect(s.writes).toBe("allow");
      }
    });

    it("broker without hard_stop still gets normal grace", () => {
      const exp = T0;
      const claims = baseClaims({ tier: "broker", exp: iso(exp), grace_days: 30 });
      expect(evaluateLicenseState({ claims, nowMs: exp + DAY }).status).toBe("grace");
    });
  });

  it("defaults grace to 30 days when grace_days is absent", () => {
    const exp = T0;
    const { grace_days, ...rest } = baseClaims({ exp: iso(exp) });
    void grace_days;
    expect(evaluateLicenseState({ claims: rest, nowMs: exp + 15 * DAY }).status).toBe("grace");
    expect(evaluateLicenseState({ claims: rest, nowMs: exp + 31 * DAY }).status).toBe("degraded");
  });
});
