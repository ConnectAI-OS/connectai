// Unit: OidcIdentityProvider.verify validates an inbound OIDC id token against the configured
// issuer/audience using jose's createRemoteJWKSet + jwtVerify, and maps it to a stable,
// namespaced subject `oidc:<iss>:<sub>`. Hermetic: jose is mocked (no network JWKS fetch),
// and the env (OIDC_ISSUER / OIDC_JWKS_URI / OIDC_AUDIENCE) is set per-test. Proves:
//   - a good token -> { ok:true, subject:"oidc:<iss>:<sub>" }.
//   - jwtVerify is called with { issuer, audience } so a wrong issuer / wrong audience / bad
//     signature (all of which jose surfaces as a throw) -> { ok:false } (never thrown to client).
//   - the JWKS is built from OIDC_JWKS_URI exactly once (cached across verifies).
//   - a token with no string `sub` -> { ok:false }.
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jose mock: createRemoteJWKSet records the URL it was built from and returns an opaque key
// function; jwtVerify records its (token, key, options) and returns/throws as configured.
const joseCalls: {
  createRemoteJWKSet: string[];
  jwtVerify: Array<{ token: string; options: unknown }>;
} = { createRemoteJWKSet: [], jwtVerify: [] };

let jwtVerifyResult: { payload: Record<string, unknown>; protectedHeader: unknown } | Error = {
  payload: { sub: "user-123", iss: "https://issuer.example.com" },
  protectedHeader: { alg: "RS256" },
};

const JWKS_SENTINEL = Symbol("jwks");

vi.mock("jose", () => ({
  createRemoteJWKSet: (url: URL) => {
    joseCalls.createRemoteJWKSet.push(url.toString());
    return JWKS_SENTINEL;
  },
  jwtVerify: async (token: string, _key: unknown, options: unknown) => {
    joseCalls.jwtVerify.push({ token, options });
    if (jwtVerifyResult instanceof Error) throw jwtVerifyResult;
    return jwtVerifyResult;
  },
}));

const ISS = "OIDC_ISSUER";
const JWKS = "OIDC_JWKS_URI";
const AUD = "OIDC_AUDIENCE";
const prev: Record<string, string | undefined> = {
  [ISS]: process.env[ISS],
  [JWKS]: process.env[JWKS],
  [AUD]: process.env[AUD],
};

beforeEach(() => {
  joseCalls.createRemoteJWKSet = [];
  joseCalls.jwtVerify = [];
  jwtVerifyResult = {
    payload: { sub: "user-123", iss: "https://issuer.example.com" },
    protectedHeader: { alg: "RS256" },
  };
  process.env[ISS] = "https://issuer.example.com";
  process.env[JWKS] = "https://issuer.example.com/.well-known/jwks.json";
  process.env[AUD] = "connectai-selfhost";
});

afterEach(() => {
  for (const k of [ISS, JWKS, AUD]) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

const importFresh = async () => {
  vi.resetModules();
  return import("../../src/auth/oidc-provider.js");
};

describe("OidcIdentityProvider", () => {
  it("has mode 'oidc'", async () => {
    const { OidcIdentityProvider } = await importFresh();
    expect(new OidcIdentityProvider().mode).toBe("oidc");
  });

  it("verifies a good token to a namespaced subject oidc:<iss>:<sub>", async () => {
    const { OidcIdentityProvider } = await importFresh();
    const res = await new OidcIdentityProvider().verify("good-token", "bearer");
    expect(res).toEqual({ ok: true, subject: "oidc:https://issuer.example.com:user-123" });
  });

  it("passes issuer + audience to jwtVerify (so wrong iss/aud is rejected by jose)", async () => {
    const { OidcIdentityProvider } = await importFresh();
    await new OidcIdentityProvider().verify("good-token", "bearer");
    expect(joseCalls.jwtVerify).toHaveLength(1);
    expect(joseCalls.jwtVerify[0]?.options).toMatchObject({
      issuer: "https://issuer.example.com",
      audience: "connectai-selfhost",
    });
  });

  it("builds the JWKS from OIDC_JWKS_URI and caches it across verifies", async () => {
    const { OidcIdentityProvider } = await importFresh();
    const p = new OidcIdentityProvider();
    await p.verify("t1", "bearer");
    await p.verify("t2", "bearer");
    expect(joseCalls.createRemoteJWKSet).toEqual([
      "https://issuer.example.com/.well-known/jwks.json",
    ]);
    expect(joseCalls.jwtVerify).toHaveLength(2);
  });

  it("returns { ok:false } when jose throws (bad signature / wrong issuer / wrong audience)", async () => {
    const { OidcIdentityProvider } = await importFresh();
    jwtVerifyResult = new Error("signature verification failed");
    const res = await new OidcIdentityProvider().verify("bad-token", "bearer");
    expect(res.ok).toBe(false);
  });

  it("returns { ok:false } when the payload has no string sub", async () => {
    const { OidcIdentityProvider } = await importFresh();
    jwtVerifyResult = {
      payload: { iss: "https://issuer.example.com" },
      protectedHeader: { alg: "RS256" },
    };
    const res = await new OidcIdentityProvider().verify("no-sub-token", "bearer");
    expect(res.ok).toBe(false);
  });

  it("returns { ok:false } when the OIDC env is not configured", async () => {
    delete process.env[ISS];
    const { OidcIdentityProvider } = await importFresh();
    const res = await new OidcIdentityProvider().verify("token", "bearer");
    expect(res.ok).toBe(false);
  });
});
