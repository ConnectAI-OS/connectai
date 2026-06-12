// Insights routes (M5b). The read surface over the M4 read-only Insight rows,
// plus the dismiss UI-state flag and the founder-triggered draft-from-insight
// affordance (the resolved pending-proposal source; see the controller header).
// All authRequired:true (the auth hook resolves the session-bound { userId,
// workspaceId } and sets the ALS tenant context before the handler runs). No
// route declares a workspaceId input (SR-1).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import {
  GetInsightsSchema,
  GetLearnedPreferencesSchema,
  PostInsightDismissSchema,
  PostInsightDraftSchema,
} from "../openapi/registry.js";
import { createInsightsController } from "../controllers/insights.controller.js";
import { createLearnedPreferencesController } from "../controllers/learned-preferences.controller.js";

export function createInsightsRoutes(
  prisma: PrismaClient,
): ControllerDefinition {
  const handlers = createInsightsController(prisma);
  const learned = createLearnedPreferencesController(prisma);
  return {
    basePath: "/insights",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "List the workspace's proffered-insight cards",
        tags: ["insights"],
        schema: GetInsightsSchema,
        handler: handlers.list,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/learned-preferences",
        summary: "The owner's learned email-reply preferences (CON-29)",
        tags: ["insights"],
        schema: GetLearnedPreferencesSchema,
        handler: learned.list,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/:id/dismiss",
        summary: "Dismiss an insight card (a UI state)",
        tags: ["insights"],
        schema: PostInsightDismissSchema,
        handler: handlers.dismiss,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/:id/draft",
        summary: "Draft a reply from an actionable insight (creates a PENDING proposal)",
        tags: ["insights"],
        schema: PostInsightDraftSchema,
        handler: handlers.draft,
        options: { authRequired: true },
      }),
    ],
  };
}
