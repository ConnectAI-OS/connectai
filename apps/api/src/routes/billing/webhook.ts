// POST /billing/webhook -- the Stripe webhook receiver. Registered directly (NOT
// through the typed defineRoute adapter) because Stripe signature verification
// needs the EXACT raw request bytes, and the adapter assumes a JSON-parsed body.
//
// Raw body, scoped safely: we register the route inside an ENCAPSULATED child
// plugin that installs its own application/json content-type parser returning the
// raw Buffer. Fastify content-type parsers are per-encapsulation-scope, so this
// affects ONLY /billing/webhook; every other route keeps the default JSON parser
// (request.body stays a parsed object for the typed adapter). This is the least
// invasive way to get a raw body for one route in Fastify v5.
//
// Auth + gate: config.authRequired:false (Stripe sends no Firebase token; the
// signature IS the auth). The root onRequest auth hook short-circuits on
// authRequired:false, and the entitlement hook allowlists /billing/*, so neither
// blocks this machine-to-machine call.

import type { FastifyInstance, FastifyRequest } from "fastify";
import type Stripe from "stripe";
import type { PrismaClient } from "@connectai/database";
import { getStripeClient } from "../../lib/billing/stripe-client.js";
import { getStripeWebhookSecret } from "../../lib/billing/env.js";
import { processStripeEvent } from "../../lib/billing/webhook-handlers.js";
import { STATUS } from "../../constants.js";

export function registerBillingWebhook(
  app: FastifyInstance,
  prisma: PrismaClient,
): void {
  void app.register(async (child) => {
    // Raw-buffer parser, scoped to this child only. Returning the Buffer verbatim
    // gives the handler the exact bytes Stripe signed.
    child.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_req, body, done) => {
        done(null, body);
      },
    );

    child.route({
      method: "POST",
      url: "/billing/webhook",
      config: { authRequired: false },
      handler: async (request: FastifyRequest, reply) => {
        const sig = request.headers["stripe-signature"];
        if (!sig || typeof sig !== "string") {
          return reply
            .code(STATUS.badRequest)
            .send({ error: "Missing stripe-signature header" });
        }

        // The encapsulated child-plugin parser guarantees a Buffer here; guard
        // anyway so a future parser-scope regression fails loud (400) instead of
        // silently handing a parsed object to constructEvent.
        if (!Buffer.isBuffer(request.body)) {
          request.log.error("[billing] webhook body was not a raw Buffer");
          return reply.code(STATUS.badRequest).send({ error: "Invalid body" });
        }
        const rawBody: Buffer = request.body;

        let event: Stripe.Event;
        try {
          event = getStripeClient().webhooks.constructEvent(
            rawBody,
            sig,
            getStripeWebhookSecret(),
          );
        } catch (e) {
          request.log.warn(
            { err: e instanceof Error ? e.message : String(e) },
            "[billing] webhook signature verification failed",
          );
          return reply.code(STATUS.badRequest).send({ error: "Invalid signature" });
        }

        try {
          await processStripeEvent(prisma, event);
        } catch (e) {
          // Return a non-2xx so Stripe RETRIES. A transient processing failure
          // must not be permanently swallowed: the FAILED SubscriptionEvent row
          // is reclaimed and re-applied on Stripe's redelivery (see claimEvent).
          request.log.error(
            { err: e instanceof Error ? e.message : String(e), type: event.type },
            "[billing] webhook processing error",
          );
          return reply
            .code(STATUS.internal)
            .send({ error: "Webhook processing failed" });
        }

        return reply.code(STATUS.ok).send({ received: true });
      },
    });
  });
}
