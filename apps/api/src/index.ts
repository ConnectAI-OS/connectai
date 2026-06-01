// CoBrain API bootstrap. Builds Fastify, registers CORS (scoped to WEB_ORIGIN), mounts the
// controllers via the typed-router adapter, connects Prisma (fail-fast on bad DATABASE_URL),
// and listens on API_PORT (default 4000) on 0.0.0.0. Handles graceful shutdown on
// SIGTERM/SIGINT (close Fastify -> disconnect Prisma) and crashes loudly+non-zero on
// unhandled rejections / uncaught exceptions.

import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { prisma } from "@cobrain/database";
import { registerControllers } from "./transport/fastify-adapter.js";
import { createHealthRoutes } from "./routes/health.js";
import { createWorkspaceRoutes } from "./routes/workspaces.js";

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  // rel-4 / api-2: scope CORS to the web origin instead of the permissive default.
  app.register(cors, {
    origin: process.env["WEB_ORIGIN"] ?? "http://localhost:5173",
  });

  registerControllers(app, [
    createHealthRoutes(),
    createWorkspaceRoutes(prisma),
  ]);

  return app;
}

// rel-0: graceful shutdown. Close Fastify (stop accepting/drain in-flight) then disconnect
// Prisma, then exit 0. Couples Fastify and Prisma teardown so neither leaks.
function registerShutdown(app: FastifyInstance): void {
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await app.close();
      await prisma.$disconnect();
      app.log.info("Shutdown complete (Fastify closed, Prisma disconnected).");
      process.exit(0);
    } catch (err) {
      app.log.error(err, "Error during graceful shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

async function start(): Promise<void> {
  // rel-1: build inside the guarded path so a registration-time throw (e.g. a route that
  // declares an unenforced RouteOption) is caught and surfaced rather than crashing opaquely.
  const app = buildServer();
  const port = Number(process.env["API_PORT"] ?? 4000);

  registerShutdown(app);

  // rel-2: fail fast on a missing/invalid DATABASE_URL. Connecting before listen turns a
  // misconfigured DB into a clear boot-time error + non-zero exit, instead of a late opaque
  // 500 on the first query. /health stays DB-free, so it remains a pure liveness check.
  try {
    await prisma.$connect();
  } catch (err) {
    app.log.error(
      err,
      "Failed to connect to the database. Check DATABASE_URL is set and valid.",
    );
    await app.close().catch(() => undefined);
    process.exit(1);
  }

  await app.listen({ port, host: "0.0.0.0" });
}

// rel-1: crash loudly and non-zero on programmer errors rather than limping along.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
  process.exit(1);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  process.exit(1);
});

// rel-1: guard the whole bootstrap so any thrown error is logged and exits non-zero.
start().catch((err) => {
  console.error("Failed to start CoBrain API:", err);
  process.exit(1);
});
