// CON-34 PR3 (CON-50): the licenseGuard onRequest hook wired to the live request
// path. Hermetic: the pure write-decision + DB reads are mocked, so this test asserts
// ONLY the hook's request-path behaviour:
//   - connection-create writes (POST /connections/*) are 403'd when the license blocks;
//   - the same writes pass + decorate request.licenseWrite when the license allows;
//   - reads / list / disconnect / preflight are NEVER evaluated or gated (the load-
//     bearing guarantee: a lapsed brain stays queryable, and reads pay no license cost);
//   - the evaluation high-water-mark is bumped on the (gated) write boundary;
//   - an evaluation throw FAILS CLOSED (block the write), never silently allows.

import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify from "fastify";
import type { PrismaClient } from "@connectai/database";
import type { LicenseWriteDecision } from "../../src/application/services/license/license-gate.js";

const evaluateConnectionCreateLicense = vi.fn<[], Promise<LicenseWriteDecision>>();
const bumpClockHighWaterMark = vi.fn(async () => {});

vi.mock("../../src/application/services/license/license-gate.js", () => ({
  evaluateConnectionCreateLicense,
}));
vi.mock("@connectai/database", () => ({ bumpClockHighWaterMark }));

// Imported AFTER the mocks are registered.
const { createLicenseGuardHook, LICENSE_WRITES_BLOCKED_CODE } = await import(
  "../../src/middleware/license-guard.js"
);

const ALLOW: LicenseWriteDecision = { allowed: true, reason: "active", message: null, state: null };
const BLOCK: LicenseWriteDecision = {
  allowed: false,
  reason: "degraded",
  message: "License lapsed. Your brain is read-only.",
  state: null,
};

async function buildApp() {
  const app = Fastify();
  app.addHook("onRequest", createLicenseGuardHook({} as unknown as PrismaClient));
  // Stub routes that mirror the real surface shape.
  app.post("/connections/granola", async (req) => ({ ok: true, seen: req.licenseWrite?.reason ?? null }));
  app.get("/connections", async () => ({ ok: true }));
  app.delete("/connections/:provider", async () => ({ ok: true }));
  app.get("/query", async () => ({ ok: true }));
  app.post("/query", async () => ({ ok: true })); // a non-connections write: read-path, not gated
  await app.ready();
  return app;
}

beforeEach(() => {
  evaluateConnectionCreateLicense.mockReset();
  bumpClockHighWaterMark.mockReset();
  bumpClockHighWaterMark.mockResolvedValue(undefined);
});

describe("licenseGuard onRequest hook", () => {
  it("403s a connection-create POST when the license blocks writes", async () => {
    evaluateConnectionCreateLicense.mockResolvedValue(BLOCK);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/connections/granola", payload: {} });
    expect(res.statusCode).toBe(403);
    const body = res.json();
    expect(body.error.code).toBe(LICENSE_WRITES_BLOCKED_CODE);
    expect(body.error.message).toMatch(/read-only/i);
    expect(evaluateConnectionCreateLicense).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("allows a connection-create POST when the license allows, and surfaces the decision on the request", async () => {
    evaluateConnectionCreateLicense.mockResolvedValue(ALLOW);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/connections/granola", payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, seen: "active" });
    await app.close();
  });

  it("bumps the clock high-water-mark on the gated write boundary", async () => {
    evaluateConnectionCreateLicense.mockResolvedValue(ALLOW);
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/connections/granola", payload: {} });
    expect(bumpClockHighWaterMark).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("NEVER gates or even evaluates the license on reads / list / disconnect / preflight", async () => {
    evaluateConnectionCreateLicense.mockResolvedValue(BLOCK); // would block if it ran
    const app = await buildApp();

    const get = await app.inject({ method: "GET", url: "/query" });
    expect(get.statusCode).toBe(200);
    const postQuery = await app.inject({ method: "POST", url: "/query", payload: {} });
    expect(postQuery.statusCode).toBe(200); // a non-/connections write is a read-path here
    const list = await app.inject({ method: "GET", url: "/connections" });
    expect(list.statusCode).toBe(200);
    const disconnect = await app.inject({ method: "DELETE", url: "/connections/gmail" });
    expect(disconnect.statusCode).toBe(200);
    const preflight = await app.inject({ method: "OPTIONS", url: "/connections/granola" });
    expect(preflight.statusCode).not.toBe(403);

    expect(evaluateConnectionCreateLicense).not.toHaveBeenCalled();
    expect(bumpClockHighWaterMark).not.toHaveBeenCalled();
    await app.close();
  });

  it("fails CLOSED: an evaluation throw blocks the write rather than silently allowing", async () => {
    evaluateConnectionCreateLicense.mockRejectedValue(new Error("db down"));
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/connections/granola", payload: {} });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe(LICENSE_WRITES_BLOCKED_CODE);
    await app.close();
  });
});
