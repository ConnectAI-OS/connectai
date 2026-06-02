// Connections route (M5a). GET /connections -> operationId listConnections.
// authRequired:true (the auth hook resolves the session-bound { userId,
// workspaceId } before the handler runs and wraps the request in the tenant ALS
// context). The route schema declares NO workspaceId input (SR-1); the response
// is the minimal { provider, status } list (privacy: no mailbox / display name,
// see the controller + database.md section 2).

import type { PrismaClient } from "@cobrain/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetConnectionsSchema } from "../openapi/registry.js";
import { createConnectionsController } from "../controllers/connections.controller.js";

export function createConnectionsRoutes(
  prisma: PrismaClient,
): ControllerDefinition {
  const handlers = createConnectionsController(prisma);
  return {
    basePath: "/connections",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "List the workspace's provider connections",
        tags: ["connections"],
        schema: GetConnectionsSchema,
        handler: handlers.list,
        options: { authRequired: true },
      }),
    ],
  };
}
