// Proposals route (F7). POST /proposals/:id/decision -> operationId decideProposal.
// authRequired:true (the auth hook resolves the session-bound { userId, workspaceId }
// before the handler runs). The route schema declares NO workspaceId param (SR-1);
// the body carries only { decision, editedPayload? }.

import type { PrismaClient } from "@cobrain/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { PostProposalDecisionSchema } from "../openapi/registry.js";
import { createProposalsController } from "../controllers/proposals.controller.js";
import type { ConnectorActPort } from "../application/approval/resume.js";

export function createProposalsRoutes(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
): ControllerDefinition {
  const handlers = createProposalsController(prisma, actPort);
  return {
    basePath: "/proposals",
    routes: [
      defineRoute({
        method: "POST",
        path: "/:id/decision",
        summary: "Approve, edit, or reject a proposed action",
        tags: ["proposals"],
        schema: PostProposalDecisionSchema,
        handler: handlers.decide,
        options: { authRequired: true },
      }),
    ],
  };
}
