// Unit: resolveAuthMode() reads AUTH_MODE from env. Default firebase (cloud), local/oidc for
// self-host, and an unknown value throws (fail-fast on a misconfigured instance). Hermetic: no
// DB, no routes, only env. No em dashes (CLAUDE.md).

import { describe, it, expect, afterEach } from "vitest";
import { resolveAuthMode } from "../../src/auth/auth-mode.js";

describe("resolveAuthMode", () => {
  const prev = process.env["AUTH_MODE"];
  afterEach(() => {
    if (prev === undefined) delete process.env["AUTH_MODE"];
    else process.env["AUTH_MODE"] = prev;
  });
  it("defaults to firebase when unset", () => {
    delete process.env["AUTH_MODE"];
    expect(resolveAuthMode()).toBe("firebase");
  });
  it("reads local", () => {
    process.env["AUTH_MODE"] = "local";
    expect(resolveAuthMode()).toBe("local");
  });
  it("reads oidc", () => {
    process.env["AUTH_MODE"] = "oidc";
    expect(resolveAuthMode()).toBe("oidc");
  });
  it("throws on an unknown value", () => {
    process.env["AUTH_MODE"] = "nope";
    expect(() => resolveAuthMode()).toThrow();
  });
});
