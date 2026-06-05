// Brain routes (M5b). The brain-view read surface: entities list, one entity's
// detail (routed through the M2 get_entity tool body for UI/agent parity), and
// recent summaries. All authRequired:true, session-scoped (SR-1), derived-only.

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import {
  GetBrainEntitiesSchema,
  GetBrainEntitySchema,
  GetBrainSummariesSchema,
  GetBrainSuggestionsSchema,
} from "../openapi/registry.js";
import { createBrainController } from "../controllers/brain.controller.js";

export function createBrainRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createBrainController(prisma);
  return {
    basePath: "/brain",
    routes: [
      defineRoute({
        method: "GET",
        path: "/entities",
        summary: "List the derived entities in the company brain",
        tags: ["brain"],
        schema: GetBrainEntitiesSchema,
        handler: handlers.listEntities,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/entities/:id",
        summary: "Get one entity's facts + one-hop links + breadcrumbs",
        tags: ["brain"],
        schema: GetBrainEntitySchema,
        handler: handlers.getEntity,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/summaries",
        summary: "List recent derived summaries + breadcrumbs",
        tags: ["brain"],
        schema: GetBrainSummariesSchema,
        handler: handlers.listSummaries,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/suggestions",
        summary: "Suggested questions for the Query surface, derived from the brain",
        tags: ["brain"],
        schema: GetBrainSuggestionsSchema,
        handler: handlers.suggestedQuestions,
        options: { authRequired: true },
      }),
    ],
  };
}
