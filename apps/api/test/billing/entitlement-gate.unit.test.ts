// Unit: the API hard-gate onRequest hook. Hermetic (fake prisma + fake
// request/reply); no DB, no server. Proves:
//   - allowlisted paths (/health, /auth/*, /billing/*, /oauth/*) always pass,
//     even with no auth and no subscription;
//   - OPTIONS preflight passes;
//   - an authed but UNentitled workspace is 403 subscription_required on a core
//     route, while an entitled one passes;
//   - a request with no auth on a core route passes the gate (the auth hook owns
//     the 401; the gate has no tenant to evaluate).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { createEntitlementHook } from "../../src/middleware/entitlement.js";

// This suite asserts the gate BLOCKS unentitled workspaces, which only happens
// when billing is ON. With the kill-switch off (default), the gate opens for all.
// process.env is PROCESS-WIDE and shared across files in a serial (single-process)
// vitest run, so set BILLING_ENABLED only for THIS suite and RESTORE the prior value
// after, or it leaks into later files (e.g. the tenancy suite, which expects the gate
// OPEN) and flips them to 403 depending on file-execution order.
const PRIOR_BILLING_ENABLED = process.env["BILLING_ENABLED"];
beforeAll(() => {
  process.env["BILLING_ENABLED"] = "true";
});
afterAll(() => {
  if (PRIOR_BILLING_ENABLED === undefined) delete process.env["BILLING_ENABLED"];
  else process.env["BILLING_ENABLED"] = PRIOR_BILLING_ENABLED;
});

function prismaWith(status: string | null): PrismaClient {
  return {
    subscription: {
      findUnique: async () => (status === null ? null : { status }),
    },
  } as unknown as PrismaClient;
}

type FakeReply = {
  statusCode: number | null;
  body: unknown;
  code: (n: number) => FakeReply;
  send: (b: unknown) => FakeReply;
};

function fakeReply(): FakeReply {
  const reply: FakeReply = {
    statusCode: null,
    body: null,
    code(n) {
      reply.statusCode = n;
      return reply;
    },
    send(b) {
      reply.body = b;
      return reply;
    },
  };
  return reply;
}

function run(
  hook: ReturnType<typeof createEntitlementHook>,
  request: { url: string; method?: string; auth?: { userId: string; workspaceId: string } },
): Promise<{ passed: boolean; reply: FakeReply }> {
  const reply = fakeReply();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve({ passed: true, reply });
    };
    // When the hook sends a reply instead of calling done, resolve on the next
    // tick with passed:false.
    hook(
      { url: request.url, method: request.method ?? "GET", auth: request.auth } as never,
      reply as never,
      done as never,
    );
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ passed: false, reply });
      }
    }, 20);
  });
}

const auth = { userId: "u1", workspaceId: "wsp-1" };

describe("entitlement gate hook", () => {
  it("lets allowlisted paths through with no auth and no subscription", async () => {
    const hook = createEntitlementHook(prismaWith(null));
    for (const url of [
      "/health",
      "/auth/session",
      "/billing/checkout",
      "/billing/webhook",
      "/billing/status?foo=1",
      "/oauth/gmail/authorize",
    ]) {
      const { passed } = await run(hook, { url });
      expect(passed, `${url} should pass`).toBe(true);
    }
  });

  it("lets an OPTIONS preflight through", async () => {
    const hook = createEntitlementHook(prismaWith(null));
    const { passed } = await run(hook, { url: "/query", method: "OPTIONS" });
    expect(passed).toBe(true);
  });

  it("passes a core route for an entitled workspace", async () => {
    const hook = createEntitlementHook(prismaWith("trialing"));
    const { passed } = await run(hook, { url: "/query", method: "POST", auth });
    expect(passed).toBe(true);
  });

  it("403s a core route for an unentitled workspace", async () => {
    const hook = createEntitlementHook(prismaWith("past_due"));
    const { passed, reply } = await run(hook, { url: "/query", method: "POST", auth });
    expect(passed).toBe(false);
    expect(reply.statusCode).toBe(403);
    expect(reply.body).toMatchObject({
      ok: false,
      error: { code: "subscription_required" },
    });
  });

  it("gates prefix-confusion lookalikes (/healthz, /billingX, /authfoo) when unentitled", async () => {
    // The allowlist matches path === P or path under P/, so a sibling that merely
    // shares a prefix is NOT open and must be gated.
    const hook = createEntitlementHook(prismaWith("past_due"));
    for (const url of ["/healthz", "/billingX", "/authfoo", "/oauthx"]) {
      const { passed, reply } = await run(hook, { url, method: "GET", auth });
      expect(passed, `${url} should be gated`).toBe(false);
      expect(reply.statusCode).toBe(403);
    }
  });

  it("403s a brand-new (no subscription) workspace on a core route", async () => {
    const hook = createEntitlementHook(prismaWith(null));
    const { passed, reply } = await run(hook, { url: "/brain/entities", method: "GET", auth });
    expect(passed).toBe(false);
    expect(reply.statusCode).toBe(403);
  });

  it("passes a core route when there is no authenticated workspace", async () => {
    // The auth hook owns the 401; without request.auth the gate has nothing to
    // evaluate and must not block (prisma must never be touched).
    const findUnique = vi.fn();
    const prisma = { subscription: { findUnique } } as unknown as PrismaClient;
    const hook = createEntitlementHook(prisma);
    const { passed } = await run(hook, { url: "/query", method: "POST" });
    expect(passed).toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
