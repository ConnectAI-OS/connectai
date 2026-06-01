// Workspaces route (the one sample resource). Mirrors FairShareEstate routes/me.ts.
// GET /workspaces/:id -> operationId getWorkspace.

import type { PrismaClient } from "@cobrain/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetWorkspaceSchema } from "../openapi/registry.js";
import { createWorkspaceController } from "../controllers/workspace-controller.js";

export function createWorkspaceRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createWorkspaceController(prisma);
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
        options: { authRequired: false },
      }),
    ],
  };
}
