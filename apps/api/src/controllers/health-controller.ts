// Health controller. Mirrors the FairShareEstate createXController(service) shape
// (functions/src/transport/rest/me-controller.ts), trimmed: health has no service deps.

import type { ApiResponse } from "../transport/types.js";
import type { GetHealthSchema } from "../openapi/registry.js";

export function createHealthController() {
  return {
    // Param omitted: the RouteEntry handler type permits a 0-arg function, and health
    // needs no request data. Avoids an unused-parameter lint error while preserving
    // the ApiRequest<TSchema> -> ApiResponse<TSchema> typing on the return.
    async getHealth(): Promise<ApiResponse<GetHealthSchema>> {
      return { ok: true, data: { service: "cobrain-api", status: "ok" } };
    },
  };
}
