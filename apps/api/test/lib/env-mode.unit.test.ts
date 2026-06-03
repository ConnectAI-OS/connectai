// Unit: isNonProdEnv() is DEFAULT-DENY (fail-closed). Only NODE_ENV exactly
// 'development' or 'test' counts as non-production; everything else (undefined,
// '', 'production', 'staging', 'Production', 'prod', typos) is production, so a
// dev-only backdoor gated on this helper can never arm in an unknown env.
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isNonProdEnv } from "../../src/lib/env-mode.js";

describe("isNonProdEnv (fail-closed env-mode helper)", () => {
  const original = process.env["NODE_ENV"];

  beforeEach(() => {
    delete process.env["NODE_ENV"];
  });

  afterEach(() => {
    if (original === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = original;
  });

  it("is TRUE only for exactly 'development' and 'test'", () => {
    process.env["NODE_ENV"] = "development";
    expect(isNonProdEnv()).toBe(true);
    process.env["NODE_ENV"] = "test";
    expect(isNonProdEnv()).toBe(true);
  });

  it("treats 'production' as production (false)", () => {
    process.env["NODE_ENV"] = "production";
    expect(isNonProdEnv()).toBe(false);
  });

  it("treats undefined NODE_ENV as production (false)", () => {
    delete process.env["NODE_ENV"];
    expect(isNonProdEnv()).toBe(false);
  });

  it("treats empty-string NODE_ENV as production (false)", () => {
    process.env["NODE_ENV"] = "";
    expect(isNonProdEnv()).toBe(false);
  });

  it("treats 'staging' as production (false)", () => {
    process.env["NODE_ENV"] = "staging";
    expect(isNonProdEnv()).toBe(false);
  });

  it("treats casing variants and typos as production (false)", () => {
    for (const v of ["Production", "PROD", "prod", "developement", "tst", "dev"]) {
      process.env["NODE_ENV"] = v;
      expect(isNonProdEnv(), `NODE_ENV=${v}`).toBe(false);
    }
  });
});
