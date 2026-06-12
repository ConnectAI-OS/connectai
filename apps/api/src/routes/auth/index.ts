// Auth route barrel. Registers the session-establish (POST /auth/session), session-clear
// (POST /auth/signout), signup-provision (POST /auth/signup), and self-host password-login
// (POST /auth/local/login) routes directly on the Fastify instance. All are authRequired:false.
// Signup + local-login need prisma (they read/write User rows), so prisma is threaded through.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { registerSessionRoute } from "./session.js";
import { registerSignoutRoute } from "./signout.js";
import { registerSignupRoute } from "./signup.js";
import { registerLocalLoginRoute } from "./local-login.js";
import { registerLocalPasswordRoute } from "./local-password.js";

export function registerAuthRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  registerSessionRoute(app);
  registerSignoutRoute(app);
  registerSignupRoute(app, prisma);
  // Self-host password login. Always mounted; the handler returns 404 outside AUTH_MODE=local.
  registerLocalLoginRoute(app, prisma);
  // Self-host day-2 password change (S9 / TASK-21). Always mounted; 404 outside AUTH_MODE=local.
  registerLocalPasswordRoute(app, prisma);
}
