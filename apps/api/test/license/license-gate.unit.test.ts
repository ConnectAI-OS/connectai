// CON-34 PR2 (CON-51): the pure write-decision truth table. Hermetic (no DB, no env):
// it exercises decideLicenseWrite directly, which is what the async wrapper delegates to.
//
// The load-bearing rules:
//   - cloud mode is DORMANT: always allow here (the Stripe path governs), even if the
//     license state would block. This is the single anti-double-gate switch.
//   - selfhost: active/grace allow; degraded/unlicensed/frozen block; an allowing state
//     still blocks when capacity is at the limit (graceful over-limit: block N+1, keep N).

import { describe, it, expect } from "vitest";
import { decideLicenseWrite } from "../../src/application/services/license/license-gate.js";
import type { LicenseState, LicenseStatus, CapacityDecision } from "@connectai/license";

function state(status: LicenseStatus, writes: "allow" | "block"): LicenseState {
  return { status, reads: "allow", writes, banner: null, graceDaysRemaining: 0, reason: status };
}

const ACTIVE = state("active", "allow");
const GRACE = state("grace", "allow");
const DEGRADED = state("degraded", "block");
const UNLICENSED = state("unlicensed", "block");
const FROZEN = state("frozen", "block");

describe("decideLicenseWrite", () => {
  it("cloud mode is dormant: allows even when the license state would block", () => {
    for (const s of [ACTIVE, DEGRADED, UNLICENSED, FROZEN, null]) {
      const d = decideLicenseWrite({ mode: "cloud", state: s });
      expect(d.allowed).toBe(true);
      expect(d.reason).toBe("dormant");
      expect(d.state).toBeNull();
    }
  });

  it("selfhost ACTIVE / GRACE allow writes", () => {
    expect(decideLicenseWrite({ mode: "selfhost", state: ACTIVE }).allowed).toBe(true);
    expect(decideLicenseWrite({ mode: "selfhost", state: GRACE }).allowed).toBe(true);
  });

  it("selfhost DEGRADED / UNLICENSED / FROZEN block writes", () => {
    expect(decideLicenseWrite({ mode: "selfhost", state: DEGRADED }).allowed).toBe(false);
    expect(decideLicenseWrite({ mode: "selfhost", state: UNLICENSED }).allowed).toBe(false);
    expect(decideLicenseWrite({ mode: "selfhost", state: FROZEN }).allowed).toBe(false);
  });

  it("selfhost with no license (null state) blocks and reads the unlicensed reason", () => {
    const d = decideLicenseWrite({ mode: "selfhost", state: null });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("unlicensed");
    expect(d.message).toMatch(/import/i);
  });

  it("over-limit blocks the N+1 even when the license state allows (graceful capacity)", () => {
    const atLimit: CapacityDecision = {
      allowCreate: false,
      resource: "connectors",
      current: 10,
      limit: 10,
      reason: "at_limit",
    };
    const d = decideLicenseWrite({ mode: "selfhost", state: ACTIVE, capacity: atLimit });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("over_limit");
    expect(d.message).toMatch(/limit reached/i);
  });

  it("within-limit capacity does not block an allowing state", () => {
    const within: CapacityDecision = {
      allowCreate: true,
      resource: "connectors",
      current: 3,
      limit: 10,
      reason: "within_limit",
    };
    expect(decideLicenseWrite({ mode: "selfhost", state: ACTIVE, capacity: within }).allowed).toBe(true);
  });
});
