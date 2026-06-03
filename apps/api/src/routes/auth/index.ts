// Auth route barrel. Registers the session-establish (POST /auth/session) and session-clear
// (POST /auth/signout) routes directly on the Fastify instance. Both are authRequired:false.

import type { FastifyInstance } from "fastify";
import { registerSessionRoute } from "./session.js";
import { registerSignoutRoute } from "./signout.js";

export function registerAuthRoutes(app: FastifyInstance): void {
  registerSessionRoute(app);
  registerSignoutRoute(app);
}
