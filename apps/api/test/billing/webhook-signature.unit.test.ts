// Unit: the Stripe webhook route verifies signatures and reads the raw body.
// Hermetic: a Fastify app with ONLY the webhook plugin registered (its own
// raw-buffer parser), a fake prisma whose workspace lookup returns null so a
// validly-signed event short-circuits before any further DB work. No real DB.
//
// Proves: missing signature -> 400; bad signature -> 400 (no processing); a
// correctly-signed event is accepted (200 received) AND the raw body survived
// the content-type parser (constructEvent would have thrown otherwise).

import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import crypto from "node:crypto";
import type { PrismaClient } from "@connectai/database";
import { registerBillingWebhook } from "../../src/routes/billing/webhook.js";

process.env["STRIPE_SECRET_KEY"] = "sk_test_unit";
process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_unit";

function signed(payload: string, secret = "whsec_unit"): string {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

async function buildApp(prisma: PrismaClient) {
  const app = Fastify();
  registerBillingWebhook(app, prisma);
  await app.ready();
  return app;
}

const noopWorkspacePrisma = {
  // resolveWorkspace -> null short-circuits before any subscription writes.
  workspace: { findUnique: async () => null },
} as unknown as PrismaClient;

describe("POST /billing/webhook signature verification", () => {
  it("400s when the stripe-signature header is missing", async () => {
    const app = await buildApp(noopWorkspacePrisma);
    const res = await app.inject({
      method: "POST",
      url: "/billing/webhook",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ id: "evt_1", type: "checkout.session.completed" }),
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s on a bad signature and never processes the event", async () => {
    const findUnique = vi.fn(async () => null);
    const prisma = { workspace: { findUnique } } as unknown as PrismaClient;
    const app = await buildApp(prisma);
    const res = await app.inject({
      method: "POST",
      url: "/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=deadbeef" },
      payload: JSON.stringify({ id: "evt_1", type: "checkout.session.completed" }),
    });
    expect(res.statusCode).toBe(400);
    expect(findUnique).not.toHaveBeenCalled();
    await app.close();
  });

  it("accepts a correctly-signed event (raw body preserved)", async () => {
    const app = await buildApp(noopWorkspacePrisma);
    const payload = JSON.stringify({
      id: "evt_ok",
      type: "checkout.session.completed",
      data: { object: { client_reference_id: "wsp-1", subscription: "sub_1" } },
    });
    const res = await app.inject({
      method: "POST",
      url: "/billing/webhook",
      headers: { "content-type": "application/json", "stripe-signature": signed(payload) },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true });
    await app.close();
  });
});
