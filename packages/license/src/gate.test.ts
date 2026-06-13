import { describe, it, expect } from "vitest";
import { licenseLayerArmed, resolveWriteGate } from "./gate.js";

// CTO merge gate: the cloud/self-host mutual-exclusion seam (highest risk) is
// tested in PR1, not deferred. The license layer and the Stripe path must never
// both gate the same request.

describe("deployment-mode mutual exclusion", () => {
  it("arms the license layer only in self-host mode", () => {
    expect(licenseLayerArmed("selfhost")).toBe(true);
    expect(licenseLayerArmed("cloud")).toBe(false);
  });

  it("is dormant in cloud mode even when the license evaluation says block", () => {
    // A lapsed/expired self-host license must NOT double-gate a cloud request
    // that Stripe already governs.
    expect(resolveWriteGate("cloud", "block")).toBe("dormant");
    expect(resolveWriteGate("cloud", "allow")).toBe("dormant");
  });

  it("applies the license decision in self-host mode", () => {
    expect(resolveWriteGate("selfhost", "allow")).toBe("allow");
    expect(resolveWriteGate("selfhost", "block")).toBe("block");
  });
});
