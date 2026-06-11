// S7 (sec): the LOCAL-MODE same-origin CSRF defense in the auth hook. The self-host console
// (AUTH_MODE=local) is cookie-only (the LocalAuthProvider holds no Bearer), so the strict
// Bearer-for-mutations CSRF gate would block every authed mutation (the model pull, insight drafts,
// proposal decisions). For local mode the hook accepts the cookie on a MUTATING request ONLY when
// the request Origin is in the WEB_ORIGIN allowlist (the standard Origin-header CSRF defense).
//
// This proves:
//   - local + allowlisted Origin + cookie  -> ALLOWED (200);
//   - local + FOREIGN Origin + cookie      -> REJECTED (401, the CSRF vector is closed);
//   - local + NO Origin + cookie           -> REJECTED (401, a non-browser client must send a Bearer);
//   - firebase + allowlisted Origin + cookie -> REJECTED (401, the strict gate is UNCHANGED off local);
//   - any mode: a GET is still cookie-allowed (the relaxation is mutation-specific).
//
// Hermetic: the IdentityProvider is mocked to a trivial verifier and resolveAuthMode is mocked, so
// there is no jose/firebase/network/DB. No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";

// A trivial provider: "good:<uid>" -> subject, anything else -> error. Covers both Bearer + cookie.
vi.mock("../../src/auth/provider-registry.js", () => ({
  getIdentityProvider: () => ({
    verify: async (cred: string) =>
      typeof cred === "string" && cred.startsWith("good:")
        ? { ok: true, subject: cred.slice("good:".length) }
        : { ok: false, error: "bad credential" },
  }),
}));

// resolveAuthMode is read by the hook's local-CSRF check; drive it per test.
const authMode = vi.hoisted(() => ({ value: "local" as string }));
vi.mock("../../src/auth/auth-mode.js", () => ({
  resolveAuthMode: () => authMode.value,
}));

// webOrigins is the allowlist the Origin is checked against; pin it deterministically.
const webOrigin = vi.hoisted(() => ({ value: ["http://localhost:5280"] as string[] }));
vi.mock("../../src/routes/oauth/request-origin.js", () => ({
  webOrigins: () => webOrigin.value,
}));

const { createAuthHook } = await import("../../src/middleware/auth.js");

function makePrisma(): PrismaClient {
  return {
    user: {
      findUnique: async ({ where }: { where: { authSubjectId: string } }) =>
        where.authSubjectId === "known-uid" ? { id: "user-1", workspaceId: "wsp-1" } : null,
    },
  } as unknown as PrismaClient;
}

async function inject(opts: {
  method: "POST" | "GET";
  origin?: string;
  cookie?: boolean;
  bearer?: boolean;
}): Promise<number> {
  const Fastify = (await import("fastify")).default;
  const cookie = (await import("@fastify/cookie")).default;
  const app = Fastify({ logger: false });
  await app.register(cookie);
  app.addHook("onRequest", createAuthHook(makePrisma()));
  app.route({ method: opts.method, url: "/r", handler: async () => ({ ok: true, data: { done: true } }) });
  await app.ready();
  const res = await app.inject({
    method: opts.method,
    url: "/r",
    headers: {
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.bearer ? { authorization: "Bearer good:known-uid" } : {}),
    },
    ...(opts.cookie ? { cookies: { __session: "good:known-uid" } } : {}),
  });
  await app.close();
  return res.statusCode;
}

beforeEach(() => {
  authMode.value = "local";
  webOrigin.value = ["http://localhost:5280"];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("local-mode same-origin cookie-mutation gate", () => {
  it("local + allowlisted Origin: a cookie-only POST is allowed (200)", async () => {
    expect(await inject({ method: "POST", origin: "http://localhost:5280", cookie: true })).toBe(200);
  });

  it("local + FOREIGN Origin: a cookie-only POST is rejected (401)", async () => {
    expect(await inject({ method: "POST", origin: "http://evil.example.com", cookie: true })).toBe(401);
  });

  it("local + NO Origin header: a cookie-only POST is rejected (401)", async () => {
    expect(await inject({ method: "POST", cookie: true })).toBe(401);
  });

  it("firebase + allowlisted Origin: a cookie-only POST is STILL rejected (401, strict gate)", async () => {
    authMode.value = "firebase";
    expect(await inject({ method: "POST", origin: "http://localhost:5280", cookie: true })).toBe(401);
  });

  it("a Bearer POST is allowed regardless of Origin (the SPA path is unaffected)", async () => {
    expect(await inject({ method: "POST", bearer: true })).toBe(200);
  });

  it("a cookie-only GET is allowed (the relaxation is mutation-specific)", async () => {
    expect(await inject({ method: "GET", cookie: true })).toBe(200);
  });

  // test-4 (sec-1): pin the EXACT-MATCH invariant. The gate compares the request Origin against the
  // allowlist with `includes` (a byte-exact match), so a literal "*" entry can NEVER act as a
  // wildcard that relaxes the gate. (sec-1 additionally DROPS "*" from webOrigins() at the source, so
  // in practice the allowlist would be empty/foreign here; either way a foreign Origin must 401.) A
  // wildcard origin defeating the same-origin CSRF defense would be a security regression, so this is
  // a negative test guarding against it.
  it('local + a literal "*" allowlist + a FOREIGN Origin + cookie POST is STILL rejected (401, no wildcard relax)', async () => {
    // Pin the invariant directly: even if a literal "*" leaked into the allowlist, the gate's
    // byte-exact `includes` match means a foreign Origin never matches, so the cookie mutation is
    // rejected. (sec-1 additionally DROPS "*" from webOrigins() at the source, so the live allowlist
    // would not even contain it; this test guards the gate independently of that filter.)
    webOrigin.value = ["*"];
    expect(await inject({ method: "POST", origin: "http://evil.example.com", cookie: true })).toBe(401);
  });
});
