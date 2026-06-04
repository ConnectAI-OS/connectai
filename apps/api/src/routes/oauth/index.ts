// OAuth route plugin. Mounts GET /oauth/:provider/authorize and GET /oauth/:provider/callback. Both
// are authRequired:true (the F1 onRequest auth hook resolves { userId, workspaceId } and wraps the
// request in the tenant ALS context before either handler runs). @fastify/cookie is registered once
// in index.ts (F1) and reused here for the oauth_state cookie set/clear.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { registerOAuthAuthorizeRoute } from "./[provider]/authorize.js";
import { registerOAuthCallbackRoute } from "./[provider]/callback.js";

export function registerOAuthRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
): void {
  registerOAuthAuthorizeRoute(app);
  registerOAuthCallbackRoute(app, prisma);
}
