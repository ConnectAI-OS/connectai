// Billing controller. checkout/portal/status, all session-scoped: workspaceId is
// read from req.workspaceId (the auth hook's session binding, SR-1), never from
// input. An expected BillingError (already subscribed / no customer yet) maps to
// its HTTP status; anything else rethrows to the adapter's generic 500.

import type { ApiRequest, ApiResponse } from "../transport/types.js";
import type { PrismaClient } from "@connectai/database";
import type {
  PostCheckoutSchema,
  PostPortalSchema,
  GetBillingStatusSchema,
} from "../openapi/registry.js";
import { createCheckoutSession } from "../lib/billing/checkout.js";
import { createPortalSession } from "../lib/billing/portal.js";
import { getBillingStatus } from "../lib/billing/status.js";
import { BillingError } from "../lib/billing/errors.js";

function billingErr<T>(error: BillingError): ApiResponse<T> {
  return {
    ok: false,
    error: { code: error.code, message: error.message, statusHint: error.status },
  };
}

export function createBillingController(prisma: PrismaClient) {
  return {
    async checkout(
      req: ApiRequest<PostCheckoutSchema>,
    ): Promise<ApiResponse<PostCheckoutSchema>> {
      try {
        const { url } = await createCheckoutSession(prisma, req.workspaceId);
        return { ok: true, data: { url } };
      } catch (e) {
        if (e instanceof BillingError) return billingErr(e);
        throw e;
      }
    },

    async portal(
      req: ApiRequest<PostPortalSchema>,
    ): Promise<ApiResponse<PostPortalSchema>> {
      try {
        const { url } = await createPortalSession(prisma, req.workspaceId);
        return { ok: true, data: { url } };
      } catch (e) {
        if (e instanceof BillingError) return billingErr(e);
        throw e;
      }
    },

    async status(
      req: ApiRequest<GetBillingStatusSchema>,
    ): Promise<ApiResponse<GetBillingStatusSchema>> {
      const data = await getBillingStatus(prisma, req.workspaceId);
      return { ok: true, data };
    },
  };
}
