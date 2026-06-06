// getSigningKey: resolves the ES256 signing key from MCP_OAUTH_SIGNING_JWK
// (prod, vault-sourced) or an ephemeral non-prod fallback. The published public
// JWK must never contain the private component.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair, exportJWK, type JWK } from "jose";
import { getSigningKey, __setSigningKeyForTests } from "../../../src/routes/mcp/oauth/keys.js";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  __setSigningKeyForTests(null); // clear the module cache
});

afterEach(() => {
  __setSigningKeyForTests(null);
  vi.unstubAllEnvs();
});

describe("getSigningKey", () => {
  it("generates an ephemeral key in a dev env when no JWK is configured", async () => {
    vi.stubEnv("MCP_OAUTH_SIGNING_JWK", undefined);
    const key = await getSigningKey();
    expect(key.kid).toBeTruthy();
    expect(key.publicJwk.kty).toBe("EC");
    // The published JWK is PUBLIC only: no private `d`.
    expect((key.publicJwk as Record<string, unknown>)["d"]).toBeUndefined();
    expect(key.publicJwk.alg).toBe("ES256");
    expect(key.publicJwk.use).toBe("sig");
  });

  it("loads a configured private JWK and publishes only its public half", async () => {
    const { privateKey } = await generateKeyPair("ES256", { extractable: true });
    const privJwk = { ...(await exportJWK(privateKey)), kid: "prod-key-1", alg: "ES256" } as JWK;
    expect(privJwk.d).toBeTruthy(); // sanity: the private JWK has d
    __setSigningKeyForTests(null);
    vi.stubEnv("MCP_OAUTH_SIGNING_JWK", JSON.stringify(privJwk));

    const key = await getSigningKey();
    expect(key.kid).toBe("prod-key-1");
    expect((key.publicJwk as Record<string, unknown>)["d"]).toBeUndefined();
    expect(key.publicJwk.x).toBe(privJwk.x);
    expect(key.publicJwk.kid).toBe("prod-key-1");
  });
});
