// Integration: the webhook idempotency + RECOVERY ledger against a real DB.
// Covers the reviewer-flagged gaps around the HIGH finding fix (claimEvent):
//   1. a validly-processed event creates the Subscription + one COMPLETED row;
//   2. a re-delivery of the SAME event id is a no-op (no double-processing);
//   3. RECOVERY: an event whose sync throws is marked FAILED, and a later
//      re-delivery of the same id RECLAIMS the FAILED row and re-applies it
//      (the bug was: "recorded" suppressed reprocessing forever);
//   4. concurrent duplicate delivery yields exactly one applied event.
//
// Hermetic-ish: a throwaway pgvector container (migrated) + the real
// processStripeEvent against real Prisma. Stripe itself is mocked (subscriptions
// .retrieve) so no network; the signature/HTTP layer is covered by the unit test.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const stripe = vi.hoisted(() => ({ retrieve: vi.fn() }));
vi.mock("../../src/lib/billing/stripe-client.js", () => ({
  getStripeClient: () => ({ subscriptions: { retrieve: stripe.retrieve } }),
}));

import { processStripeEvent } from "../../src/lib/billing/webhook-handlers.js";

const CONTAINER_NAME = `connectai-billing-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55471;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;
const PRICE_ID = "price_test_200";

let prisma: import("@connectai/database").PrismaClient;
let isWorkspaceEntitled: typeof import("@connectai/database").isWorkspaceEntitled;
// process.env is PROCESS-WIDE in a serial vitest run; capture the prior value so the
// afterAll can RESTORE it and BILLING_ENABLED does not leak into later files (e.g.
// the tenancy suite, which expects the entitlement gate OPEN).
const PRIOR_BILLING_ENABLED = process.env["BILLING_ENABLED"];

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// A synthetic Stripe subscription in the 2026-03-25.dahlia shape (period fields
// on the expanded latest invoice).
function fakeSub(id: string, status = "trialing") {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    status,
    customer: "cus_test_1",
    cancel_at_period_end: false,
    items: { data: [{ id: "si_1", price: { id: PRICE_ID } }] },
    latest_invoice: { period_start: now, period_end: now + 14 * 24 * 3600 },
  };
}

function checkoutEvent(eventId: string, workspaceId: string, subId: string) {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: { object: { client_reference_id: workspaceId, subscription: subId } },
  } as unknown as import("stripe").Stripe.Event;
}

async function newWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: `wh-${randomUUID().slice(0, 8)}` } });
  return ws.id;
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["STRIPE_PRICE_ID"] = PRICE_ID;
  // This suite asserts isWorkspaceEntitled flips with subscription status, which
  // only holds when billing is ON. With the kill-switch off (default) it is
  // always true.
  process.env["BILLING_ENABLED"] = "true";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  isWorkspaceEntitled = db.isWorkspaceEntitled;
}, 180_000);

afterAll(async () => {
  if (PRIOR_BILLING_ENABLED === undefined) delete process.env["BILLING_ENABLED"];
  else process.env["BILLING_ENABLED"] = PRIOR_BILLING_ENABLED;
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

beforeEach(() => {
  stripe.retrieve.mockReset();
});

describe("webhook idempotency + recovery (real DB)", () => {
  it("applies an event once: Subscription trialing + one COMPLETED row, and re-delivery no-ops", async () => {
    const ws = await newWorkspace();
    stripe.retrieve.mockResolvedValue(fakeSub("sub_1"));
    const event = checkoutEvent(`evt_${randomUUID()}`, ws, "sub_1");

    await processStripeEvent(prisma, event);

    expect(await isWorkspaceEntitled(prisma, ws)).toBe(true);
    const sub = await prisma.subscription.findUnique({ where: { workspaceId: ws } });
    expect(sub?.status).toBe("trialing");
    expect(sub?.stripeCustomerId).toBe("cus_test_1");
    let events = await prisma.subscriptionEvent.findMany({ where: { workspaceId: ws } });
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("COMPLETED");

    // Re-deliver the SAME event id -> no-op (no second sync, still one row).
    stripe.retrieve.mockClear();
    await processStripeEvent(prisma, event);
    expect(stripe.retrieve).not.toHaveBeenCalled();
    events = await prisma.subscriptionEvent.findMany({ where: { workspaceId: ws } });
    expect(events).toHaveLength(1);
  });

  it("recovers a FAILED event on re-delivery (reclaim + re-apply)", async () => {
    const ws = await newWorkspace();
    const event = checkoutEvent(`evt_${randomUUID()}`, ws, "sub_2");

    // First delivery: the Stripe re-read throws (transient). Handler marks FAILED
    // and rethrows (the route would 500 -> Stripe retries).
    stripe.retrieve.mockRejectedValueOnce(new Error("stripe 429"));
    await expect(processStripeEvent(prisma, event)).rejects.toThrow();

    let row = await prisma.subscriptionEvent.findUnique({ where: { stripeEventId: event.id } });
    expect(row?.status).toBe("FAILED");
    expect(row?.failureReason).toContain("429");
    expect(await isWorkspaceEntitled(prisma, ws)).toBe(false); // not applied yet

    // Re-delivery of the SAME id: the FAILED row is reclaimed and re-applied.
    stripe.retrieve.mockResolvedValue(fakeSub("sub_2"));
    await processStripeEvent(prisma, event);

    row = await prisma.subscriptionEvent.findUnique({ where: { stripeEventId: event.id } });
    expect(row?.status).toBe("COMPLETED");
    expect(await isWorkspaceEntitled(prisma, ws)).toBe(true);
    // Still exactly one ledger row for this event id.
    const all = await prisma.subscriptionEvent.findMany({ where: { workspaceId: ws } });
    expect(all).toHaveLength(1);
  });

  it("collapses concurrent duplicate delivery to exactly one applied event", async () => {
    const ws = await newWorkspace();
    stripe.retrieve.mockResolvedValue(fakeSub("sub_3"));
    const event = checkoutEvent(`evt_${randomUUID()}`, ws, "sub_3");

    // Fire the same event twice in parallel; the unique stripeEventId serializes
    // them so exactly one claims+applies, the other no-ops.
    await Promise.all([processStripeEvent(prisma, event), processStripeEvent(prisma, event)]);

    const events = await prisma.subscriptionEvent.findMany({ where: { workspaceId: ws } });
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("COMPLETED");
    const sub = await prisma.subscription.findUnique({ where: { workspaceId: ws } });
    expect(sub?.status).toBe("trialing");
  });

  it("invoice.payment_failed flips an active subscription to past_due (un-entitled)", async () => {
    const ws = await newWorkspace();
    // Seed an active subscription first (checkout completed).
    stripe.retrieve.mockResolvedValue(fakeSub("sub_4", "active"));
    await processStripeEvent(prisma, checkoutEvent(`evt_${randomUUID()}`, ws, "sub_4"));
    expect(await isWorkspaceEntitled(prisma, ws)).toBe(true);

    // payment_failed -> re-sync returns past_due.
    stripe.retrieve.mockResolvedValue(fakeSub("sub_4", "past_due"));
    const invoiceEvent = {
      id: `evt_${randomUUID()}`,
      type: "invoice.payment_failed",
      data: {
        object: {
          parent: { type: "subscription_details", subscription_details: { subscription: "sub_4" } },
        },
      },
    } as unknown as import("stripe").Stripe.Event;
    await processStripeEvent(prisma, invoiceEvent);

    const sub = await prisma.subscription.findUnique({ where: { workspaceId: ws } });
    expect(sub?.status).toBe("past_due");
    expect(await isWorkspaceEntitled(prisma, ws)).toBe(false);
  });
});
