// Auth route barrel. Registers the session-establish (POST /auth/session), session-clear
// (POST /auth/signout), and signup-provision (POST /auth/signup) routes directly on the
// Fastify instance. All three are authRequired:false. Signup needs prisma (it writes the
// Workspace + User rows), so prisma is threaded through.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { registerSessionRoute } from "./session.js";
import { registerSignoutRoute } from "./signout.js";
import { registerSignupRoute } from "./signup.js";

export function registerAuthRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  registerSessionRoute(app);
  registerSignoutRoute(app);
  registerSignupRoute(app, prisma);
}
