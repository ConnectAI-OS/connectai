// Policies route (M10, AC-5 / AC-7). GET /policies -> listPolicies;
// POST /policies/:id/decision -> decidePolicy. authRequired:true (the auth hook
// resolves the session-bound { userId, workspaceId } before the handler runs and
// wraps the request in the tenant ALS context). The route schemas declare NO
// workspaceId input (SR-1); the decision body carries only { decision,
// editedStatement? }. The decide_policy tool-bus path mirrors this route (parity).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import {
  GetPoliciesSchema,
  PostPolicyDecisionSchema,
} from "../openapi/registry.js";
import { createPoliciesController } from "../controllers/policies.controller.js";

export function createPoliciesRoutes(
  prisma: PrismaClient,
): ControllerDefinition {
  const handlers = createPoliciesController(prisma);
  return {
    basePath: "/policies",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "List policy/procedure records (default: PROPOSED drafts needing confirmation)",
        tags: ["policies"],
        schema: GetPoliciesSchema,
        handler: handlers.list,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/:id/decision",
        summary: "Confirm, edit, or reject a derived policy/procedure draft",
        tags: ["policies"],
        schema: PostPolicyDecisionSchema,
        handler: handlers.decide,
        options: { authRequired: true },
      }),
    ],
  };
}
