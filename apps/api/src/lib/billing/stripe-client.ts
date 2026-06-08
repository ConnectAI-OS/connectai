// Stripe SDK factory. Lifted verbatim from crew-workforce predecessor
// (agent-configuration-service/src/lib/billing/stripe-client.ts), restyled to the
// connectai api conventions (double quotes, semicolons).
//
// The STRIPE_API_BASE override is load-bearing: it points the SDK at the local
// Stripe mock (scripts/test/stripe-mock-server.js, wired into dev:stack) so the
// whole checkout -> webhook loop runs end-to-end without touching real Stripe.

import Stripe from "stripe";

// Pinned API version. crew runs this same version; the period fields moved onto
// the latest invoice here (see subscription-sync.ts extractPeriod), so the pin
// must stay in lockstep with that helper.
const STRIPE_API_VERSION = "2026-03-25.dahlia";

/**
 * Build a Stripe SDK instance from STRIPE_SECRET_KEY.
 *
 * When STRIPE_API_BASE is set (local mock / test double) the URL is parsed into
 * host/port/protocol and forwarded to the constructor so the SDK talks to the
 * mock instead of api.stripe.com.
 */
export function getStripeClient(): Stripe {
  const secretKey = process.env["STRIPE_SECRET_KEY"];
  if (!secretKey) throw new Error("STRIPE_SECRET_KEY is not configured");

  const opts: Stripe.StripeConfig = {
    apiVersion: STRIPE_API_VERSION as Stripe.LatestApiVersion,
    maxNetworkRetries: 2,
  };

  const stripeApiBase = process.env["STRIPE_API_BASE"];
  if (stripeApiBase) {
    // Strip a trailing /v1 -- the SDK appends it automatically.
    const normalized = stripeApiBase.replace(/\/v1\/?$/, "");
    const url = new URL(normalized);
    opts.host = url.hostname;
    opts.port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    opts.protocol = url.protocol.replace(":", "") as "http" | "https";
  }

  return new Stripe(secretKey, opts);
}
