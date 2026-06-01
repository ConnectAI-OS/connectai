// Health route. Mirrors FairShareEstate createXRoutes(service): ControllerDefinition
// (functions/src/routes/me.ts). GET /health -> operationId getHealth.

import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetHealthSchema } from "../openapi/registry.js";
import { createHealthController } from "../controllers/health-controller.js";

export function createHealthRoutes(): ControllerDefinition {
  const handlers = createHealthController();
  return {
    basePath: "/health",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "Liveness/readiness probe",
        tags: ["meta"],
        schema: GetHealthSchema,
        handler: handlers.getHealth,
        options: { authRequired: false },
      }),
    ],
  };
}
