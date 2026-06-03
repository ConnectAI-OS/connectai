// Stripe webhook event processing. Adapted from crew-workforce
// src/app/api/webhooks/stripe/route.ts, trimmed to the single-plan model (no
// topups, no Connect, no per-seat quantity reconcile).
//
// Idempotency + recovery + audit (claimEvent): every event we act on owns a
// SubscriptionEvent row keyed by the unique stripeEventId. A COMPLETED row means
// the event was fully applied, so a re-delivery is a clean no-op. A row that is
// still PENDING/FAILED, or a PROCESSING row left STALE by a crashed prior
// attempt, is RECLAIMED and reprocessed: "recorded" must not be mistaken for
// "applied". On a processing failure the webhook route returns a non-2xx so
// Stripe retries; that retry reclaims the FAILED row and re-applies the change.
//
// status is always re-read LIVE from Stripe (syncSubscriptionFromStripe), so
// out-of-order delivery converges to Stripe's truth rather than a stale payload.
//
// These handlers run with NO ambient workspace context (the webhook route is
// authRequired:false, so the auth hook never establishes runWithWorkspace). The
// @connectai/database tenant backstop EXEMPTS context-free calls, which is correct
// here: the webhook is a trusted, Stripe-signature-verified system path keyed by
// Stripe identifiers, not a user request. workspaceId is resolved from the
// signed event payload (client_reference_id / subscription metadata) or by
// looking up the local row by the Stripe subscription id.
//
// PRIVACY: the stored audit payload is REDACTED to operational identifiers only
// (event/object/customer/subscription ids + status), never the customer email,
// name, or billing address that a raw Stripe object can carry into a durable
// table (.claude/rules/database.md). The Stripe secret never touches the DB.

import type Stripe from "stripe";
import type { PrismaClient } from "@connectai/database";
import { Prisma } from "@connectai/database";
import { syncSubscriptionFromStripe } from "./subscription-sync.js";

// A PROCESSING row older than this is assumed orphaned by a crashed attempt and
// is reclaimable; a fresher one is treated as another worker actively in flight.
const STALE_PROCESSING_MS = 2 * 60 * 1000;

function idOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    return (value as { id: string }).id;
  }
  return null;
}

// Redact a raw Stripe object down to non-PII operational identifiers for audit.
function redactEventObject(
  event: Stripe.Event,
): Prisma.InputJsonValue {
  const o = event.data.object as unknown as Record<string, unknown>;
  return {
    eventId: event.id,
    eventType: event.type,
    objectId: typeof o["id"] === "string" ? o["id"] : null,
    status: typeof o["status"] === "string" ? o["status"] : null,
    customer: idOf(o["customer"]),
    subscription: idOf(o["subscription"]),
    clientReferenceId:
      typeof o["client_reference_id"] === "string" ? o["client_reference_id"] : null,
    cancelAtPeriodEnd:
      typeof o["cancel_at_period_end"] === "boolean" ? o["cancel_at_period_end"] : null,
  };
}

/**
 * Claim the event for processing. Returns the row id to process under, or null
 * when the event was already fully applied (COMPLETED) or is being handled by a
 * live concurrent worker. A FAILED / PENDING / stale-PROCESSING row is reclaimed
 * (atomically, so exactly one worker wins) and reprocessed.
 */
async function claimEvent(
  prisma: PrismaClient,
  workspaceId: string,
  event: Stripe.Event,
): Promise<string | null> {
  try {
    const row = await prisma.subscriptionEvent.create({
      data: {
        workspaceId,
        stripeEventId: event.id,
        eventType: event.type,
        status: "PROCESSING",
        payload: redactEventObject(event),
      },
      select: { id: true },
    });
    return row.id;
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) {
      throw e;
    }
  }

  // Already seen. Decide whether a prior attempt left it reprocessable.
  const existing = await prisma.subscriptionEvent.findUnique({
    where: { stripeEventId: event.id },
    select: { id: true, status: true, updatedAt: true },
  });
  if (!existing || existing.status === "COMPLETED") return null;
  if (
    existing.status === "PROCESSING" &&
    Date.now() - existing.updatedAt.getTime() < STALE_PROCESSING_MS
  ) {
    return null; // another worker is actively handling it
  }
  // Atomically reclaim a FAILED / PENDING / stale-PROCESSING row so only one
  // worker reprocesses it (the status guard makes the update single-winner).
  const reclaimed = await prisma.subscriptionEvent.updateMany({
    where: { id: existing.id, status: existing.status },
    data: { status: "PROCESSING", failureReason: null },
  });
  return reclaimed.count === 1 ? existing.id : null;
}

async function markEvent(
  prisma: PrismaClient,
  id: string,
  status: "COMPLETED" | "FAILED",
  failureReason?: string,
): Promise<void> {
  await prisma.subscriptionEvent.update({
    where: { id },
    data: { status, failureReason: failureReason ?? null },
  });
}

// Run the per-event work under a claimed row: mark COMPLETED on success, FAILED
// (and rethrow, so the route 500s and Stripe retries) on failure.
async function runClaimed(
  prisma: PrismaClient,
  workspaceId: string,
  event: Stripe.Event,
  work: () => Promise<void>,
): Promise<void> {
  const id = await claimEvent(prisma, workspaceId, event);
  if (!id) return;
  try {
    await work();
    await markEvent(prisma, id, "COMPLETED");
  } catch (e) {
    await markEvent(prisma, id, "FAILED", e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/**
 * Stripe API 2026-03-25.dahlia moved the subscription id off invoice.subscription
 * onto invoice.parent.subscription_details.subscription.
 */
function getSubscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const parent = invoice.parent;
  if (!parent || parent.type !== "subscription_details") return null;
  const sub = parent.subscription_details?.subscription;
  if (!sub) return null;
  return typeof sub === "string" ? sub : sub.id;
}

/** Resolve + verify a workspace id, returning null if it does not exist. */
async function resolveWorkspace(
  prisma: PrismaClient,
  workspaceId: string | null | undefined,
): Promise<string | null> {
  if (!workspaceId) return null;
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true },
  });
  return ws ? ws.id : null;
}

async function handleCheckoutCompleted(
  prisma: PrismaClient,
  session: Stripe.Checkout.Session,
  event: Stripe.Event,
): Promise<void> {
  // Trust only our own signed reference, then verify it maps to a real workspace.
  const workspaceId = await resolveWorkspace(prisma, session.client_reference_id);
  if (!workspaceId) return;
  const subscriptionId = idOf(session.subscription);
  if (!subscriptionId) return;

  await runClaimed(prisma, workspaceId, event, () =>
    syncSubscriptionFromStripe(prisma, subscriptionId, workspaceId),
  );
}

async function handleSubscriptionEvent(
  prisma: PrismaClient,
  subscription: Stripe.Subscription,
  event: Stripe.Event,
): Promise<void> {
  // Prefer the workspaceId we stamped into subscription_data.metadata at checkout
  // (self-sufficient even if this arrives before checkout.session.completed);
  // fall back to the local row keyed by the Stripe subscription id.
  let workspaceId = await resolveWorkspace(
    prisma,
    subscription.metadata?.["workspaceId"],
  );
  if (!workspaceId) {
    const local = await prisma.subscription.findUnique({
      where: { stripeId: subscription.id },
      select: { workspaceId: true },
    });
    workspaceId = local?.workspaceId ?? null;
  }
  if (!workspaceId) return;

  const resolvedWorkspaceId = workspaceId;
  await runClaimed(prisma, resolvedWorkspaceId, event, () =>
    syncSubscriptionFromStripe(prisma, subscription.id, resolvedWorkspaceId),
  );
}

async function handleInvoiceEvent(
  prisma: PrismaClient,
  invoice: Stripe.Invoice,
  event: Stripe.Event,
): Promise<void> {
  const stripeSubId = getSubscriptionIdFromInvoice(invoice);
  if (!stripeSubId) return;
  const local = await prisma.subscription.findUnique({
    where: { stripeId: stripeSubId },
    select: { workspaceId: true },
  });
  if (!local) return;
  const workspaceId = local.workspaceId;

  // Re-sync so status reflects Stripe truth: invoice.paid -> active,
  // invoice.payment_failed -> past_due (which un-entitles the workspace).
  await runClaimed(prisma, workspaceId, event, () =>
    syncSubscriptionFromStripe(prisma, stripeSubId, workspaceId),
  );
}

/**
 * Dispatch a verified Stripe event. The switch narrows event.data.object via the
 * Stripe SDK's discriminated Event union (no unsafe casts). Unhandled types are
 * acknowledged (no-op). Throws on a processing error so the route can 500 and
 * Stripe retries; the FAILED SubscriptionEvent row is reclaimed on redelivery.
 */
export async function processStripeEvent(
  prisma: PrismaClient,
  event: Stripe.Event,
): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
      await handleCheckoutCompleted(prisma, event.data.object, event);
      return;
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await handleSubscriptionEvent(prisma, event.data.object, event);
      return;
    case "invoice.paid":
    case "invoice.payment_failed":
      await handleInvoiceEvent(prisma, event.data.object, event);
      return;
    default:
      return;
  }
}
