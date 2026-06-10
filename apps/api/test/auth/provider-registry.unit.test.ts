// Unit: getIdentityProvider() lazily builds and caches the IdentityProvider for the resolved
// AUTH_MODE. Proves the selection matrix (unset -> firebase, "local" -> local, "oidc" -> oidc),
// that the instance is cached across calls within a mode, and that __resetProviderRegistryForTest
// drops the cache so a test can switch modes. Hermetic: no provider .verify is called here (no
// firebase-admin / vault / jose), only construction + identity. No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getIdentityProvider,
  __resetProviderRegistryForTest,
} from "../../src/auth/provider-registry.js";

const MODE = "AUTH_MODE";
const prev = process.env[MODE];

beforeEach(() => {
  __resetProviderRegistryForTest();
});

afterEach(() => {
  if (prev === undefined) delete process.env[MODE];
  else process.env[MODE] = prev;
  __resetProviderRegistryForTest();
});

describe("getIdentityProvider", () => {
  it("returns a firebase provider when AUTH_MODE is unset (cloud default)", () => {
    delete process.env[MODE];
    expect(getIdentityProvider().mode).toBe("firebase");
  });

  it("returns a local provider when AUTH_MODE=local", () => {
    process.env[MODE] = "local";
    expect(getIdentityProvider().mode).toBe("local");
  });

  it("returns an oidc provider when AUTH_MODE=oidc", () => {
    process.env[MODE] = "oidc";
    expect(getIdentityProvider().mode).toBe("oidc");
  });

  it("caches the provider instance across calls", () => {
    process.env[MODE] = "local";
    const a = getIdentityProvider();
    const b = getIdentityProvider();
    expect(a).toBe(b);
  });

  it("__resetProviderRegistryForTest drops the cache so a mode switch takes effect", () => {
    process.env[MODE] = "firebase";
    expect(getIdentityProvider().mode).toBe("firebase");
    process.env[MODE] = "local";
    // Without a reset the cached firebase provider would still be returned.
    __resetProviderRegistryForTest();
    expect(getIdentityProvider().mode).toBe("local");
  });
});
