// Health routes. Mirrors FairShareEstate createXRoutes(service): ControllerDefinition
// (functions/src/routes/me.ts).
//
// Two routes, deliberately distinct:
//   - GET /health -> operationId getHealth. The cheap, DB-free LIVENESS probe.
//     authRequired:false. Contract unchanged: { service, status:"ok" }, no dependency touch.
//   - GET /health/components -> operationId getComponentHealth (S4 / TASK-4). The operator-only
//     component readiness aggregator. authRequired:true; the S8/S10 console dashboard consumes it.

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetHealthSchema, GetComponentHealthSchema } from "../openapi/registry.js";
import { createHealthController } from "../controllers/health-controller.js";

export function createHealthRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createHealthController(prisma);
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
      // S4: operator-only component readiness aggregator. authRequired:true so only an
      // authenticated operator (the console) can read the discrete dependency states.
      defineRoute({
        method: "GET",
        path: "/components",
        summary: "Operator component-level readiness (db, migrations, vault, inference, connectors)",
        tags: ["meta"],
        schema: GetComponentHealthSchema,
        handler: handlers.getComponentHealth,
        options: { authRequired: true },
      }),
    ],
  };
}
