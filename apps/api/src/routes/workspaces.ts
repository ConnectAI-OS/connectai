// Workspaces route (the worked authed + scoped resource). GET /workspaces/:id ->
// operationId getWorkspace. F1: authRequired:true (the auth hook resolves the session-bound
// { userId, workspaceId } before the handler runs) and the controller is wired to the
// Prisma-backed scoped repository. The route schema declares NO workspaceId param (SR-1).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetWorkspaceSchema } from "../openapi/registry.js";
import { createWorkspaceController } from "../controllers/workspace-controller.js";
import { PrismaWorkspaceRepository } from "../infrastructure/prisma/workspace-repository.js";

export function createWorkspaceRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createWorkspaceController(
    new PrismaWorkspaceRepository(prisma),
  );
  return {
    basePath: "/workspaces",
    routes: [
      defineRoute({
        method: "GET",
        path: "/:id",
        summary: "Get a workspace by id",
        tags: ["workspaces"],
        schema: GetWorkspaceSchema,
        handler: handlers.getWorkspace,
        options: { authRequired: true },
      }),
    ],
  };
}
