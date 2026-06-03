// Create a Stripe Billing Portal session so a subscriber can update their card or
// cancel. Adapted from crew-workforce portal.ts. The customer id comes from the
// local Subscription row (written by the checkout/subscription webhooks).

import type { PrismaClient } from "@connectai/database";
import { getStripeClient } from "./stripe-client.js";
import { getAppUrl } from "./env.js";
import { noCustomer } from "./errors.js";

export async function createPortalSession(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<{ url: string }> {
  const stripe = getStripeClient();

  const subscription = await prisma.subscription.findUnique({
    where: { workspaceId },
    select: { stripeCustomerId: true },
  });
  if (!subscription?.stripeCustomerId) {
    throw noCustomer();
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: subscription.stripeCustomerId,
    return_url: `${getAppUrl()}/billing`,
  });
  return { url: session.url };
}
