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
import { assertDeploymentInferenceCoherent } from "@connectai/inference";
import {
  createBoss,
  registerSchedules,
  QUEUE_SYNC_TICK,
  JOB_RETRY_POLICY,
  loopTickCron,
  type BossHandle,
} from "./pgboss.js";
import { registerHandlers } from "./handlers.js";
import { buildLoopOrchestrator } from "./loop/index.js";
import { releaseStaleLeases } from "./sync/claim.js";
import { registerConnectionFreshnessTool } from "./sync/coverage.js";
import { getReplica } from "./sync/registry.js";

const HEALTH_PORT = Number(process.env["LOOP_SVC_HEALTH_PORT"] ?? 4100);

function log(message: string): void {
  console.log(`[loop-svc] ${message}`);
}

function startHealthServer(): Server {
  const server = createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", replicaId: getReplica().replicaId }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(HEALTH_PORT, () => log(`/healthz listening on :${HEALTH_PORT}`));
  // Do not keep the process alive solely for the health server (the boss + handlers do).
  server.unref();
  return server;
}

async function main(): Promise<void> {
  // S3 / sec-1: refuse to boot a HALF-CONFIGURED self-host worker. A self-host
  // inference provider (COBRAIN_INFERENCE_PROVIDER=ollama|byo) set while
  // COBRAIN_DEPLOYMENT_MODE != selfhost leaves the fail-closed inference guard
  // DORMANT, so the worker would silently route through ConnectAI's billed
  // gateway. Crash loudly at boot instead. Cloud/prod boot is a no-op.
  assertDeploymentInferenceCoherent();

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
  const loop = buildLoopOrchestrator({ boss: handle.boss, prisma });
  await loop.scheduleTick(loopTickCron());
  registerHandlers(handle.boss, prisma, loop);
  await registerSchedules(handle.boss);
  await loop.start();
  await handle.boss.send(QUEUE_SYNC_TICK, {}, JOB_RETRY_POLICY);
  registerConnectionFreshnessTool(prisma);

  const health = startHealthServer();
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
