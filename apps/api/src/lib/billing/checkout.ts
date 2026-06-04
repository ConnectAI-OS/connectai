// Create a Stripe Checkout Session for the workspace's single $200/mo subscription
// with a 14-day card-up-front trial. Adapted from crew-workforce checkout.ts,
// stripped of the per-seat / worker / locale machinery (one fixed price, qty 1).
//
// The session is always in subscription mode with trial_period_days=14 and
// payment_method_collection='always', so a card is collected up front and Stripe
// auto-charges $200 when the trial ends.

import type { PrismaClient } from "@connectai/database";
import { getStripeClient } from "./stripe-client.js";
import { getStripePriceId, getAppUrl, TRIAL_PERIOD_DAYS } from "./env.js";
import { alreadySubscribed } from "./errors.js";

export async function createCheckoutSession(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<{ url: string }> {
  const stripe = getStripeClient();
  const priceId = getStripePriceId();
  const appUrl = getAppUrl();

  // Existing customer id (from a prior subscription) so Stripe reuses the same
  // account; plus the workspace owner's email as the fallback for a brand-new
  // customer. We never call customers.create directly: Stripe creates the
  // customer from customer_email and we read the id back off the synced
  // subscription, so a re-run cannot orphan a duplicate customer.
  const existing = await prisma.subscription.findUnique({
    where: { workspaceId },
    select: { stripeCustomerId: true, status: true },
  });

  // Guard: refuse to open a second checkout when one is already live. The portal
  // is the path for an active/trialing subscriber to manage their plan.
  if (existing?.status === "active" || existing?.status === "trialing") {
    throw alreadySubscribed();
  }

  const customerFields: { customer?: string; customer_email?: string } = {};
  if (existing?.stripeCustomerId) {
    customerFields.customer = existing.stripeCustomerId;
  } else {
    const owner = await prisma.user.findFirst({
      where: { workspaceId, role: "OWNER" },
      select: { email: true },
    });
    if (owner?.email) {
      customerFields.customer_email = owner.email;
    } else {
      // Data-integrity signal: a workspace OWNER should always have an email.
      // Stripe still renders checkout and collects one, so this degrades rather
      // than fails, but it is worth surfacing.
      console.warn(
        `[billing] workspace ${workspaceId} has no OWNER email; checkout will collect one`,
      );
    }
  }

  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: { workspaceId },
    subscription_data: {
      metadata: { workspaceId },
      trial_period_days: TRIAL_PERIOD_DAYS,
    },
    // Collect a card during the trial so billing auto-starts when it ends.
    payment_method_collection: "always",
    // Show the "Add promotion code" field on the hosted checkout page so a
    // coupon / promo code can be applied to the subscription.
    allow_promotion_codes: true,
    client_reference_id: workspaceId,
    success_url: `${appUrl}/billing?status=success`,
    cancel_url: `${appUrl}/billing?status=cancel`,
    ...customerFields,
  });

  if (!session.url) {
    throw new Error("Stripe returned a checkout session without a URL");
  }
  return { url: session.url };
}
