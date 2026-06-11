// Unit: the auth hook's failure-reason instrumentation. Proves resolveAuth returns a DISTINCT,
// loggable reason for each rejection path (so a prod 401 is diagnosable), and that the hook logs
// that reason server-side while the RESPONSE body stays the generic 401 (no leak).
//
// Hermetic: firebase-admin verifyIdToken is mocked, prisma is an in-memory fake, no network/DB.
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";

// "good:<uid>" -> { uid }. "bad" -> throws (simulates a wrong-project/expired token OR a
// firebase-admin init failure, both of which surface here as a thrown error).
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("good:")) {
        return { uid: token.slice("good:".length) };
      }
      throw new Error("Decoding Firebase ID token failed");
    },
    verifySessionCookie: async (cookie: string) => {
      if (typeof cookie === "string" && cookie.startsWith("good:")) {
        return { uid: cookie.slice("good:".length) };
      }
      throw new Error("Firebase session cookie has invalid signature");
    },
  }),
}));

const { resolveAuth } = await import("../../src/middleware/auth.js");

// Fake prisma: a single known user maps uid "known-uid" -> { id, workspaceId }.
function makePrisma(): PrismaClient {
  return {
    user: {
      findUnique: async ({ where }: { where: { authSubjectId: string } }) =>
        where.authSubjectId === "known-uid"
          ? { id: "user-1", workspaceId: "wsp-1" }
          : null,
    },
  } as unknown as PrismaClient;
}

describe("resolveAuth failure reasons", () => {
  it("no-credential when neither Bearer nor cookie is present", async () => {
    const r = await resolveAuth(makePrisma(), undefined, undefined, false);
    expect(r).toEqual({ ok: false, failure: { reason: "no-credential" } });
  });

  it("no-credential on a MUTATING method with only a cookie (cookie refused, sec-2 CSRF gate)", async () => {
    const r = await resolveAuth(makePrisma(), undefined, "good:known-uid", true);
    expect(r).toEqual({ ok: false, failure: { reason: "no-credential" } });
  });

  it("verify-failed (source bearer) carries the underlying error detail", async () => {
    const r = await resolveAuth(makePrisma(), "Bearer bad", undefined, false);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.failure.reason).toBe("verify-failed");
    expect(r.failure).toMatchObject({ source: "bearer", detail: /Decoding Firebase ID token/ });
  });

  it("verify-failed (source cookie) on a non-mutating cookie-only request", async () => {
    const r = await resolveAuth(makePrisma(), undefined, "bad-cookie", false);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.failure).toMatchObject({ reason: "verify-failed", source: "cookie" });
  });

  it("uid-invalid when the verified uid violates UID_PATTERN", async () => {
    // A slash is excluded by UID_PATTERN (no path chars).
    const r = await resolveAuth(makePrisma(), "Bearer good:bad/uid", undefined, false);
    expect(r).toEqual({ ok: false, failure: { reason: "uid-invalid" } });
  });

  it("user-not-found when the uid verifies but no User row maps to it", async () => {
    const r = await resolveAuth(makePrisma(), "Bearer good:ghost-uid", undefined, false);
    expect(r).toEqual({
      ok: false,
      failure: { reason: "user-not-found", uid: "ghost-uid" },
    });
  });

  it("ok with { userId, workspaceId } on a valid Bearer for a provisioned user", async () => {
    const r = await resolveAuth(makePrisma(), "Bearer good:known-uid", undefined, false);
    expect(r).toEqual({ ok: true, auth: { userId: "user-1", workspaceId: "wsp-1" } });
  });

  it("Bearer takes precedence over a cookie", async () => {
    const r = await resolveAuth(makePrisma(), "Bearer good:known-uid", "good:other", false);
    expect(r).toEqual({ ok: true, auth: { userId: "user-1", workspaceId: "wsp-1" } });
  });

  // S7 local-mode CSRF relaxation: the cookieMutationAllowed flag (passed true by the hook ONLY for
  // a local-mode same-origin mutation) lets a cookie-only MUTATING request authenticate. Default
  // false keeps the strict Bearer-for-mutations gate for firebase/oidc.
  it("a MUTATING cookie-only request is ALLOWED when cookieMutationAllowed=true (local same-origin)", async () => {
    const r = await resolveAuth(makePrisma(), undefined, "good:known-uid", true, true);
    expect(r).toEqual({ ok: true, auth: { userId: "user-1", workspaceId: "wsp-1" } });
  });

  it("a MUTATING cookie-only request is still REJECTED when cookieMutationAllowed=false (default gate)", async () => {
    const r = await resolveAuth(makePrisma(), undefined, "good:known-uid", true, false);
    expect(r).toEqual({ ok: false, failure: { reason: "no-credential" } });
  });
});

describe("auth hook logging (server-side reason, opaque response)", () => {
  it("logs the failure reason to the server log but returns a generic 401 body", async () => {
    const { createAuthHook } = await import("../../src/middleware/auth.js");
    const Fastify = (await import("fastify")).default;

    // Capture log lines via a pino stream.
    const lines: Array<Record<string, unknown>> = [];
    const app = Fastify({
      logger: {
        level: "warn",
        stream: {
          write: (s: string) => {
            try {
              lines.push(JSON.parse(s));
            } catch {
              /* ignore non-JSON */
            }
          },
        },
      },
    });
    app.addHook("onRequest", createAuthHook(makePrisma()));
    app.get("/protected", async () => ({ ok: true, data: { secret: 1 } }));
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer bad" },
    });

    expect(res.statusCode).toBe(401);
    const body = res.json();
    // RESPONSE stays opaque: generic message, no reason, no detail leaked.
    expect(body).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Missing or invalid auth token." },
    });
    expect(JSON.stringify(body)).not.toMatch(/verify-failed|Decoding Firebase/);

    // SERVER LOG carries the diagnosable reason.
    const warn = lines.find((l) => l["msg"] === "auth rejected");
    expect(warn).toBeDefined();
    expect((warn?.["authFailure"] as Record<string, unknown>)?.["reason"]).toBe(
      "verify-failed",
    );

    await app.close();
  });
});
