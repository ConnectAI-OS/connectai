// Connections route (M5a). GET /connections -> operationId listConnections.
// authRequired:true (the auth hook resolves the session-bound { userId,
// workspaceId } before the handler runs and wraps the request in the tenant ALS
// context). The route schema declares NO workspaceId input (SR-1); the response
// is the minimal { provider, status } list (privacy: no mailbox / display name,
// see the controller + database.md section 2).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import {
  GetConnectionsSchema,
  DeleteConnectionSchema,
  PostConnectGranolaSchema,
  PostConnectGitHubSchema,
  PostConnectDiscordSchema,
  PostConnectWithTokenSchema,
} from "../openapi/registry.js";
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
      // Connector-platform activation: POST /connections/granola paste-key onboarding
      // (mutating, authRequired:true, session-scoped). Validates the grn_ key, vaults
      // it, and creates the READY connection + brain Connection.
      defineRoute({
        method: "POST",
        path: "/granola",
        summary: "Connect Granola with a pasted API key",
        tags: ["connections"],
        schema: PostConnectGranolaSchema,
        handler: handlers.connectGranola,
        options: { authRequired: true },
      }),
      // Connector-platform activation: POST /connections/github GitHub App
      // installation onboarding. Validates the installation id and vaults only
      // derived operational metadata for the workspace.
      defineRoute({
        method: "POST",
        path: "/github",
        summary: "Connect GitHub with a GitHub App installation id",
        tags: ["connections"],
        schema: PostConnectGitHubSchema,
        handler: handlers.connectGitHub,
        options: { authRequired: true },
      }),
      // Connector-platform activation: POST /connections/discord bot-token
      // onboarding (mutating, authRequired:true, session-scoped). Validates the
      // bot token, vaults it, and creates the READY connection + brain Connection.
      defineRoute({
        method: "POST",
        path: "/discord",
        summary: "Connect Discord with a pasted bot token",
        tags: ["connections"],
        schema: PostConnectDiscordSchema,
        handler: handlers.connectDiscord,
        options: { authRequired: true },
      }),
      // CON-31: POST /connections/token is the generalized BYO-token onboarding
      // path (Slack, Notion, Linear, Stripe, Intercom, Calendly). Validates the
      // pasted token live, vaults it, and creates the READY connection + brain
      // Connection. One endpoint, discriminated by `provider`.
      defineRoute({
        method: "POST",
        path: "/token",
        summary: "Connect a token-capable provider with a pasted token",
        tags: ["connections"],
        schema: PostConnectWithTokenSchema,
        handler: handlers.connectWithToken,
        options: { authRequired: true },
      }),
      // M8-3: DELETE /connections/:provider disconnects a source (mutating,
      // authRequired:true, session-scoped). Mirrored as the disconnect_source
      // tool-bus path (agent parity).
      defineRoute({
        method: "DELETE",
        path: "/:provider",
        summary: "Disconnect a source (drop credential, revoke token, keep derived brain)",
        tags: ["connections"],
        schema: DeleteConnectionSchema,
        handler: handlers.disconnect,
        options: { authRequired: true },
      }),
    ],
  };
}
