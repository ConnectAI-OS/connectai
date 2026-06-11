// Health controller. Mirrors the FairShareEstate createXController(service) shape
// (functions/src/transport/rest/me-controller.ts).
//
// Two surfaces, deliberately distinct:
//   - getHealth: the cheap, DB-free LIVENESS stub. NO dependency touch. Unchanged contract.
//   - getComponentHealth (S4 / TASK-4): the operator-only component readiness aggregator.
//     authRequired:true; reads cheap, timeout-bounded, fault-isolated per-component state
//     and ALWAYS returns 200 (a failing component is reported `down`, never a thrown 500).

import type { PrismaClient } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import type {
  GetHealthSchema,
  GetComponentHealthSchema,
} from "../openapi/registry.js";
import {
  collectComponentHealth,
  buildComponentHealthProbes,
} from "../application/services/health/component-health.js";

// prisma is injected so getComponentHealth can run its cheap DB probes (SELECT 1, the
// migration aggregate, the per-workspace connector counts) against the same client the rest
// of the app uses. getHealth ignores it (it must stay DB-free).
export function createHealthController(prisma: PrismaClient) {
  return {
    // Param omitted: the RouteEntry handler type permits a 0-arg function, and liveness
    // needs no request data. This is the cheap DB-free probe; it does NOT touch prisma.
    async getHealth(): Promise<ApiResponse<GetHealthSchema>> {
      return { ok: true, data: { service: "cobrain-api", status: "ok" } };
    },

    // S4: the operator readiness aggregator. workspaceId is session-bound (SR-1), used only
    // to scope the per-workspace connector counts. Each check is fault-isolated inside
    // collectComponentHealth, so the handler returns a 200 report even when a dependency is
    // down (the named cause rides in the component's `detail`, REQ-W3 / AC-4).
    async getComponentHealth(
      req: ApiRequest<GetComponentHealthSchema>,
    ): Promise<ApiResponse<GetComponentHealthSchema>> {
      const probes = buildComponentHealthProbes({
        prisma,
        workspaceId: req.workspaceId,
      });
      const report = await collectComponentHealth(probes);
      return { ok: true, data: report };
    },
  };
}
