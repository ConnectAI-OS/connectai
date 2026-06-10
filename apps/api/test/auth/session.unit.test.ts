// Unit: POST /auth/session exchanges a Firebase id token for a __session cookie. Hermetic: the
// Firebase emulator flag is set so the handler stores the raw id token after verifyIdToken (the
// emulator branch), and firebase-admin is mocked ("token:<uid>" verifies, anything else throws).
//
// S1 Task 9 adds the AUTH_MODE guard: the route is firebase-only. This suite asserts BOTH:
//   - firebase mode (default) is byte-identical to today: a good token -> 200 + an httpOnly
//     __session cookie; a bad token -> 401; a bad body -> 400.
//   - local mode -> 404 not_found (the route is disabled; self-host uses /auth/local/login).
// No DB. No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";

vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("token:")) {
        return { uid: token.slice("token:".length) };
      }
      throw new Error("invalid token");
    },
  }),
}));

const { registerSessionRoute } = await import("../../src/routes/auth/session.js");

const EMU = "FIREBASE_AUTH_EMULATOR_HOST";
const prevEmu = process.env[EMU];
const prevMode = process.env["AUTH_MODE"];

let app: FastifyInstance;

beforeEach(async () => {
  delete process.env["AUTH_MODE"]; // firebase default
  process.env[EMU] = "127.0.0.1:9099"; // emulator branch: secure:false, raw id token stored
  app = Fastify();
  app.register(cookie);
  registerSessionRoute(app);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

afterAll(() => {
  if (prevEmu === undefined) delete process.env[EMU];
  else process.env[EMU] = prevEmu;
  if (prevMode === undefined) delete process.env["AUTH_MODE"];
  else process.env["AUTH_MODE"] = prevMode;
});

function session(payload: unknown) {
  return app.inject({ method: "POST", url: "/auth/session", payload });
}

describe("POST /auth/session (firebase mode)", () => {
  it("exchanges a valid id token for an httpOnly __session cookie", async () => {
    const res = await session({ idToken: "token:uid-1" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { ok: true } });
    const setCookie = res.headers["set-cookie"];
    const cookieStr = Array.isArray(setCookie) ? setCookie.join("\n") : String(setCookie ?? "");
    // @fastify/cookie URL-encodes the value, so the ":" is percent-encoded.
    expect(cookieStr).toMatch(/__session=token%3Auid-1/);
    expect(cookieStr.toLowerCase()).toContain("httponly");
    expect(cookieStr.toLowerCase()).toContain("samesite=lax");
  });

  it("returns 401 on an invalid token (no cookie set)", async () => {
    const res = await session({ idToken: "garbage" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthorized");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("returns 400 on a malformed body", async () => {
    const res = await session({});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation_failed");
  });
});

describe("POST /auth/session is disabled outside firebase mode", () => {
  it("returns 404 not_found in AUTH_MODE=local", async () => {
    process.env["AUTH_MODE"] = "local";
    const res = await session({ idToken: "token:uid-1" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("not_found");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});
