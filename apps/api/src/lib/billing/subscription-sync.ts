// Re-read the live subscription from Stripe and upsert the local Subscription row.
// Adapted from crew-workforce subscription-sync.ts, flattened for the single-plan
// model: the per-seat SubscriptionItem id is dropped (we never sync quantity).
//
// We always re-read from Stripe (rather than trusting the webhook payload) so
// out-of-order webhook delivery cannot persist a stale status. status is the one
// field entitlement keys on, so it must reflect Stripe's truth.

import Stripe from "stripe";
import type { PrismaClient } from "@connectai/database";
import { getStripeClient } from "./stripe-client.js";
import { getStripePriceId } from "./env.js";

/**
 * Derive period start/end from the subscription's latest invoice.
 *
 * Stripe API 2026-03-25.dahlia removed current_period_{start,end} from the
 * Subscription object; both now live on the latest invoice's period fields. When
 * the invoice is expanded we read them; otherwise we return null and persist null.
 */
function extractPeriod(invoice: string | Stripe.Invoice | null): {
  start: Date | null;
  end: Date | null;
} {
  if (!invoice || typeof invoice === "string") return { start: null, end: null };
  return {
    start: invoice.period_start ? new Date(invoice.period_start * 1000) : null,
    end: invoice.period_end ? new Date(invoice.period_end * 1000) : null,
  };
}

export async function syncSubscriptionFromStripe(
  prisma: PrismaClient,
  stripeSubscriptionId: string,
  workspaceId: string,
): Promise<void> {
  const stripe = getStripeClient();
  const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
    expand: ["latest_invoice"],
  });

  const priceId = sub.items.data[0]?.price?.id;
  // Single-plan invariant: a subscription on any other price is a config mixup.
  // We log rather than throw (one plan only, so a mismatch is not a security
  // hazard), but persist the live status so entitlement stays correct.
  if (priceId && priceId !== getStripePriceId()) {
    console.warn(
      `[billing] subscription ${stripeSubscriptionId} references unexpected price ` +
        `${priceId} (expected STRIPE_PRICE_ID=${getStripePriceId()})`,
    );
  }

  const stripeCustomerId =
    typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  // Distinguish "expand did not take" (a string id) from "genuinely no invoice
  // yet" (null): the former is a regression we want visible, since the period
  // fields drive the Billing page's renewal/trial-end date.
  if (typeof sub.latest_invoice === "string") {
    console.warn(
      `[billing] subscription ${stripeSubscriptionId} latest_invoice was not expanded; ` +
        `period dates will be null`,
    );
  }
  const { start: currentPeriodStart, end: currentPeriodEnd } = extractPeriod(
    sub.latest_invoice,
  );

  const fields = {
    stripeId: sub.id,
    stripeCustomerId,
    status: sub.status,
    currentPeriodStart,
    currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
  };

  await prisma.subscription.upsert({
    where: { workspaceId },
    create: { workspaceId, ...fields },
    update: fields,
  });
}
