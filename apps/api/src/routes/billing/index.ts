// Billing routes (checkout / portal / status). authRequired:true so the owner is
// logged in; these paths stay reachable under the entitlement gate (the gate's
// OPEN_PREFIXES allowlist includes /billing) so an unpaid or brand-new workspace
// can actually pay. The Stripe webhook is NOT here: it needs the raw request body
// for signature verification and is registered directly (see ./webhook.ts).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../../transport/types.js";
import { defineRoute } from "../../transport/types.js";
import {
  PostCheckoutSchema,
  PostPortalSchema,
  GetBillingStatusSchema,
} from "../../openapi/registry.js";
import { createBillingController } from "../../controllers/billing.controller.js";

export function createBillingRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createBillingController(prisma);
  return {
    basePath: "/billing",
    routes: [
      defineRoute({
        method: "POST",
        path: "/checkout",
        summary: "Start a Stripe Checkout session for the subscription",
        tags: ["billing"],
        schema: PostCheckoutSchema,
        handler: handlers.checkout,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/portal",
        summary: "Open the Stripe billing portal for the workspace",
        tags: ["billing"],
        schema: PostPortalSchema,
        handler: handlers.portal,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/status",
        summary: "Current subscription status + entitlement for the workspace",
        tags: ["billing"],
        schema: GetBillingStatusSchema,
        handler: handlers.status,
        options: { authRequired: true },
      }),
    ],
  };
}
