// Integration: the CORS allowlist as wired into buildServer (apps/api/src/index.ts).
//
// Reproduces the prod symptom ("Access-Control-Allow-Origin does not match http://localhost:5173")
// and proves the fix: WEB_ORIGIN is a comma-separated allowlist, every listed origin is reflected
// with credentials enabled, and an UNLISTED origin (a local dev SPA hitting the prod api) is NOT
// reflected (so the browser blocks it, the prod-only posture).
//
// A CORS preflight (OPTIONS) is answered by @fastify/cors BEFORE the auth hook or any route handler
// runs, so this needs no DB: a stub Prisma is enough to build the server.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

const ALLOWED_PRIMARY = "https://app.connai.test";
const ALLOWED_WWW = "https://www.connai.test";
const UNLISTED = "http://localhost:5173";

let app: FastifyInstance;
let savedWebOrigin: string | undefined;
let savedNodeEnv: string | undefined;

beforeAll(async () => {
  savedWebOrigin = process.env["WEB_ORIGIN"];
  savedNodeEnv = process.env["NODE_ENV"];
  // Prod-only allowlist with two origins (apex-style + www). localhost is deliberately absent.
  process.env["WEB_ORIGIN"] = `${ALLOWED_PRIMARY},${ALLOWED_WWW}`;
  process.env["NODE_ENV"] = "test";

  const serverModule = await import("../../src/index.js");
  // Preflight never touches Prisma (cors short-circuits before the auth hook), so a stub is enough.
  app = serverModule.buildServer({} as unknown as PrismaClient);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (savedWebOrigin === undefined) delete process.env["WEB_ORIGIN"];
  else process.env["WEB_ORIGIN"] = savedWebOrigin;
  if (savedNodeEnv === undefined) delete process.env["NODE_ENV"];
  else process.env["NODE_ENV"] = savedNodeEnv;
});

function preflight(origin: string) {
  return app.inject({
    method: "OPTIONS",
    url: "/connections",
    headers: {
      origin,
      "access-control-request-method": "GET",
    },
  });
}

describe("CORS allowlist", () => {
  it("reflects the first listed origin with credentials enabled", async () => {
    const res = await preflight(ALLOWED_PRIMARY);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_PRIMARY);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("reflects a SECOND listed origin (apex + www both work)", async () => {
    const res = await preflight(ALLOWED_WWW);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_WWW);
  });

  it("does NOT reflect an unlisted origin (local dev SPA stays blocked in prod)", async () => {
    const res = await preflight(UNLISTED);
    expect(res.headers["access-control-allow-origin"]).not.toBe(UNLISTED);
  });

  it("never echoes a wildcard (incompatible with credentialed requests)", async () => {
    const res = await preflight(ALLOWED_PRIMARY);
    expect(res.headers["access-control-allow-origin"]).not.toBe("*");
  });
});
