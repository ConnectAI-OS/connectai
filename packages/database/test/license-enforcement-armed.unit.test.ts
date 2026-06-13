// CON-34 PR2 (CON-51): the license-enforcement kill-switch truth table. Hermetic
// (no DB, no network). Enforcement is the analogue of isBillingEnabled(): a selfhost
// build with NO issuer keys bundled is unlicensed-by-design (OSS / eval / demo) and is
// NOT gated, so a fresh `make selfhost` box is never bricked by a missing license. A
// build WITH issuer keys (the commercial image) arms the write gate.

import { describe, it, expect } from "vitest";
import { isLicenseEnforcementArmed, resolveTrustBundle, LICENSE_TRUST_BUNDLE_ENV } from "../src/self-host-license.js";

describe("isLicenseEnforcementArmed", () => {
  it("empty / unconfigured bundle -> NOT armed (OSS/eval build, ungated)", () => {
    expect(isLicenseEnforcementArmed({})).toBe(false);
  });

  it("a bundle with at least one issuer key -> armed (commercial image)", () => {
    expect(isLicenseEnforcementArmed({ "prod-2026": "abc123" })).toBe(true);
  });

  it("resolveTrustBundle parses the env JSON into a { kid -> key } map", () => {
    const prev = process.env[LICENSE_TRUST_BUNDLE_ENV];
    try {
      process.env[LICENSE_TRUST_BUNDLE_ENV] = JSON.stringify({ "k1": "key-one", "k2": "key-two" });
      const bundle = resolveTrustBundle();
      expect(Object.keys(bundle).sort()).toEqual(["k1", "k2"]);
      expect(isLicenseEnforcementArmed(bundle)).toBe(true);

      // Malformed JSON -> fail closed to the empty (unarmed) bundle.
      process.env[LICENSE_TRUST_BUNDLE_ENV] = "{not json";
      expect(isLicenseEnforcementArmed(resolveTrustBundle())).toBe(false);

      // Unset -> empty bundle.
      delete process.env[LICENSE_TRUST_BUNDLE_ENV];
      expect(isLicenseEnforcementArmed(resolveTrustBundle())).toBe(false);
    } finally {
      if (prev === undefined) delete process.env[LICENSE_TRUST_BUNDLE_ENV];
      else process.env[LICENSE_TRUST_BUNDLE_ENV] = prev;
    }
  });
});
