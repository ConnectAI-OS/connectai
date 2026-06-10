// Unit: the local (self-host) credential + session primitives.
//   - hashPassword/verifyPassword: argon2id round-trip; wrong password fails; the hash is argon2id.
//   - issueSession + LocalIdentityProvider.verify: a jose HS256 token round-trips to its subject; a
//     tampered token, an expired token, and a non-JWT all return { ok:false } (never thrown to the
//     client).
// Hermetic: @connectai/vault is mocked so getSessionSigningKey is deterministic (no Infisical, no
// file store). No DB, no routes. argon2 runs for real (prebuilt, no node-gyp). No em dashes.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";

// Deterministic in-memory vault: the signing key is a fixed 32-byte value so issue and verify share
// it across the test (and a tampered/foreign key is distinguishable).
const vaultStore = new Map<string, string>();
vi.mock("@connectai/vault", () => ({
  readSecret: async (key: string) => {
    const v = vaultStore.get(key);
    if (v === undefined) throw new Error(`Secret not found: ${key}`);
    return v;
  },
  writeSecret: async (key: string, value: string) => {
    vaultStore.set(key, value);
  },
}));

const { hashPassword, verifyPassword, issueSession, LocalIdentityProvider } = await import(
  "../../src/auth/local-provider.js"
);
const { getSessionSigningKey, __resetSessionKeyCacheForTest } = await import(
  "../../src/auth/session-key.js"
);

beforeEach(() => {
  vaultStore.clear();
  // Pin the signing key so the suite is deterministic.
  vaultStore.set("selfhost_session_signing_key", Buffer.alloc(32, 9).toString("base64"));
  __resetSessionKeyCacheForTest();
});

describe("hashPassword / verifyPassword", () => {
  it("round-trips a correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(hash, "wrong password")).toBe(false);
  });

  it("verifyPassword returns false (no throw) on a malformed hash string", async () => {
    expect(await verifyPassword("not-a-hash", "whatever")).toBe(false);
  });
});

describe("issueSession + LocalIdentityProvider.verify", () => {
  it("issues an HS256 JWT that verifies back to its subject", async () => {
    const token = await issueSession("local:abc-123");
    // jose HS256 header.
    const header = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8"));
    expect(header.alg).toBe("HS256");

    const res = await new LocalIdentityProvider().verify(token, "cookie");
    expect(res).toEqual({ ok: true, subject: "local:abc-123" });
  });

  it("has mode 'local'", () => {
    expect(new LocalIdentityProvider().mode).toBe("local");
  });

  it("rejects a tampered token with { ok:false } (no throw)", async () => {
    const token = await issueSession("local:abc-123");
    const tampered = token.slice(0, -3) + (token.slice(-3) === "aaa" ? "bbb" : "aaa");
    const res = await new LocalIdentityProvider().verify(tampered, "cookie");
    expect(res.ok).toBe(false);
  });

  it("rejects an expired token with { ok:false }", async () => {
    const key = await getSessionSigningKey();
    const expired = await new SignJWT({ sub: "local:abc-123" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 100)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
      .sign(key);
    const res = await new LocalIdentityProvider().verify(expired, "cookie");
    expect(res.ok).toBe(false);
  });

  it("rejects a token signed with a different key", async () => {
    const foreign = await new SignJWT({ sub: "local:abc-123" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("5d")
      .sign(new Uint8Array(Buffer.alloc(32, 1)));
    const res = await new LocalIdentityProvider().verify(foreign, "cookie");
    expect(res.ok).toBe(false);
  });

  it("rejects a non-JWT bearer credential with { ok:false } (no throw)", async () => {
    const res = await new LocalIdentityProvider().verify("not.a.jwt", "bearer");
    expect(res.ok).toBe(false);
  });

  it("test-2: rejects an alg:none (unsigned) token, proving the algorithms:['HS256'] pin", async () => {
    // Forge a token whose header claims alg:none and carries NO signature (the classic alg-confusion
    // downgrade). jose's jwtVerify is pinned to HS256, so it must reject this rather than accept the
    // attacker-controlled, unsigned payload. Hand-assemble the token (jose's SignJWT will not emit
    // an unsigned token for us).
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" }), "utf8").toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        sub: "local:attacker",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      "utf8",
    ).toString("base64url");
    const unsigned = `${header}.${payload}.`;
    const res = await new LocalIdentityProvider().verify(unsigned, "cookie");
    expect(res.ok).toBe(false);
    // And the forged subject must NOT have been admitted.
    expect(res).not.toMatchObject({ ok: true, subject: "local:attacker" });
  });
});
