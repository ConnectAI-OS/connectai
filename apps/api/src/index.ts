// CoBrain API bootstrap. Builds Fastify, registers CORS, mounts the controllers via the
// typed-router adapter, and listens on API_PORT (default 4000) on 0.0.0.0.

import Fastify from "fastify";
import cors from "@fastify/cors";
import { prisma } from "@cobrain/database";
import { registerControllers } from "./transport/fastify-adapter.js";
import { createHealthRoutes } from "./routes/health.js";
import { createWorkspaceRoutes } from "./routes/workspaces.js";

export function buildServer() {
  const app = Fastify({ logger: true });

  app.register(cors);

  registerControllers(app, [
    createHealthRoutes(),
    createWorkspaceRoutes(prisma),
  ]);

  return app;
}

async function start(): Promise<void> {
  const app = buildServer();
  const port = Number(process.env["API_PORT"] ?? 4000);

  try {
    await app.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
