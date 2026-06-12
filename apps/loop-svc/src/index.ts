// loop-svc entrypoint (M3 / D2). A plain Node worker process that hosts pg-boss + the schedulers:
//   1. boot pg-boss (creates the `pgboss` schema, ensures queues),
//   2. boot-recovery: release stale ConnectionSyncClaim leases (a replica that crashed mid-sync),
//   3. register the work handlers + the cron schedules,
//   4. register the read-side connection_freshness tool on the F6 bus,
//   5. serve a tiny /healthz (so a platform health check can probe the worker),
//   6. on SIGINT/SIGTERM -> drain: stop scheduling, drain in-flight syncs (or let pg-boss re-deliver
//      from the last committed page), boss.stop({ graceful: true }), exit.
//
// PRIVACY: the worker reads/writes only derived brain rows (via M1) + orchestration state. No body
// is ever logged. All LLM/embed routes through @connectai/inference (the chokepoint).

import { createServer, type Server } from "node:http";
import { prisma } from "@connectai/database";
import {
  createBoss,
  registerSchedules,
  QUEUE_SYNC_TICK,
  JOB_RETRY_POLICY,
  loopTickCron,
  type BossHandle,
} from "./pgboss.js";
import { registerHandlers } from "./handlers.js";
import { buildLoopOrchestrator, PrismaStepLedger } from "./loop/index.js";
import type { StepLedger } from "./loop/index.js";
import { releaseStaleLeases } from "./sync/claim.js";
import { registerConnectionFreshnessTool } from "./sync/coverage.js";
import { getReplica } from "./sync/registry.js";

const HEALTH_PORT = Number(process.env["LOOP_SVC_HEALTH_PORT"] ?? 4100);
// The internal /loop/runs observability read returns at most this many runs (clamped from ?limit=).
const LOOP_RUNS_MAX = 100;
const LOOP_RUNS_DEFAULT = 20;

function log(message: string): void {
  console.log(`[loop-svc] ${message}`);
}

/**
 * The worker's internal HTTP surface (not the public api): /healthz for platform probes, and
 * /loop/runs for LoopOrchestrator observability (CON-27). /loop/runs reads the durable execution
 * ledger and returns NO-PII run + step metadata only (cause, status, attempt, timing, the stage
 * summary, a truncated error), optionally filtered to ?workspaceId=, capped at ?limit= (<= 100).
 */
function startHealthServer(ledger: StepLedger): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${HEALTH_PORT}`);

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", replicaId: getReplica().replicaId }));
      return;
    }

    if (url.pathname === "/loop/runs") {
      const workspaceId = url.searchParams.get("workspaceId") ?? undefined;
      const rawLimit = Number(url.searchParams.get("limit") ?? LOOP_RUNS_DEFAULT);
      const limit = Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), LOOP_RUNS_MAX)
        : LOOP_RUNS_DEFAULT;
      ledger
        .recentRuns({ ...(workspaceId ? { workspaceId } : {}), limit })
        .then((runs) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ runs }));
        })
        .catch((e: unknown) => {
          log(`/loop/runs error: ${e instanceof Error ? e.message : String(e)}`);
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "loop_runs_unavailable" }));
        });
      return;
    }

    res.writeHead(404);
    res.end();
  });
  server.listen(HEALTH_PORT, () => log(`/healthz + /loop/runs listening on :${HEALTH_PORT}`));
  // Do not keep the process alive solely for the health server (the boss + handlers do).
  server.unref();
  return server;
}

async function main(): Promise<void> {
  if (!process.env["DATABASE_URL"]) {
    throw new Error("loop-svc: DATABASE_URL is required");
  }

  // Boot-recovery: release any stale leases before scheduling, so a connection a crashed replica
  // left claimed is reclaimable on this boot.
  const released = await releaseStaleLeases({ prisma });
  if (released > 0) log(`released ${released} stale sync lease(s) on boot`);

  const handle: BossHandle = await createBoss();
  // v0.7 / CON-9: the continuous LoopOrchestrator drives reason->propose per workspace, replacing the
  // M4 scheduled insight pass. Built first so the sync handlers can fire its "new_data" trigger after
  // a successful sync; it registers its own loop.run handler + loop.tick safety-net schedule on start.
  // CON-27: the durable execution ledger records every run + step (observability) and lets a retry
  // resume completed steps; it also backs the /loop/runs read on the health server below.
  const ledger = new PrismaStepLedger(prisma);
  const loop = buildLoopOrchestrator({ boss: handle.boss, prisma, ledger });
  await loop.scheduleTick(loopTickCron());
  registerHandlers(handle.boss, prisma, loop);
  await registerSchedules(handle.boss);
  await loop.start();
  await handle.boss.send(QUEUE_SYNC_TICK, {}, JOB_RETRY_POLICY);
  registerConnectionFreshnessTool(prisma);

  const health = startHealthServer(ledger);
  log(`booted (replica ${getReplica().replicaId}); pg-boss schedules active`);

  let draining = false;
  const drain = async (signal: string): Promise<void> => {
    if (draining) return;
    draining = true;
    log(`${signal} received; draining`);
    try {
      // 1. Stop accepting new in-process syncs + abort in-flight, await the in-flight set to empty.
      await getReplica().concurrency.drain();
      // 2. Graceful pg-boss stop: stop polling, wait for in-flight handlers, close. A backfill that
      //    was mid-page re-delivers from the last committed page on restart (idempotent on the
      //    episode upsert key); no half-written episode survives.
      await handle.stop();
      health.close();
      await prisma.$disconnect();
      log("drained cleanly; exiting");
      process.exit(0);
    } catch (e) {
      console.error("[loop-svc] drain error:", e instanceof Error ? e.message : e);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void drain("SIGINT"));
  process.on("SIGTERM", () => void drain("SIGTERM"));
}

main().catch((e: unknown) => {
  console.error("[loop-svc] fatal:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
