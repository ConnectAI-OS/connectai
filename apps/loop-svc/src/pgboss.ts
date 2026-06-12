// pg-boss: the durable scheduler / job runner for connectai (D2). M3 is where pg-boss is stood up.
//
// PLACEMENT DECISION (the FIRST decision, shapes the app layout): pg-boss runs HERE, in a net-new
// thin worker `apps/loop-svc` (@connectai/loop-svc, the F8 loop-svc shape brought forward), NOT in the
// request-path apps/api. Rationale:
//   (a) apps/api is stateless + horizontally scalable; embedding a scheduler + long-running backfill
//       jobs in it couples request capacity to job capacity and complicates graceful deploy/drain.
//   (b) F8 already specifies apps/loop-svc as the home of the continuous loop; M3's scheduler is the
//       same process family (the re-sync tick and the M4 insight pass are both pg-boss schedules
//       here), so standing it up now means F8 EXTENDS this app rather than creating one.
//   (c) a separate worker has its own SIGTERM drain semantics (finish in-flight syncs / let pg-boss
//       re-deliver) independent of HTTP draining.
// The trade is one more deployable; for MVP-0 (Railway) that is acceptable. If the orchestrator
// prefers fewer deployables, the same modules host under apps/api/src/worker/ with a separate
// entrypoint; the worker/ boundary keeps the later split a move, not a rewrite.
//
// SCHEMA COEXISTENCE: pg-boss creates + owns its own `pgboss` schema on the SAME Postgres
// (DATABASE_URL) as the connectai Prisma schema (which lives in `public`). The two schemas coexist;
// pg-boss never touches a connectai table and the connectai $extends never sees a pgboss table. Confirmed
// on first boot: `\dn` shows both `public` and `pgboss`.
//
// PRIVACY: a job payload carries only orchestration ids (workspaceId, connectionId, phase). NO body /
// subject / address is ever placed on a job. All LLM/embed inside a handler routes through
// @connectai/inference (the F3 chokepoint); pg-boss imports no model SDK.

import PgBoss from "pg-boss";

// Queue names. sync.tick fans out due connections; sync.connection runs one connection's incremental
// sync; sync.backfill runs one budget-gated backfill page (re-enqueues itself to page); raw.sweep
// runs the EpisodeRaw hard-TTL sweep.
export const QUEUE_SYNC_TICK = "sync.tick";
export const QUEUE_SYNC_CONNECTION = "sync.connection";
export const QUEUE_SYNC_BACKFILL = "sync.backfill";
export const QUEUE_RAW_SWEEP = "raw.sweep";
// v0.7 / CON-9: the continuous LoopOrchestrator (replaces the M4 scheduled insight pass as the
// driver). loop.run executes ONE workspace's reason->propose loop run; loop.tick is the periodic
// safety-net fan-out that triggers a loop.run per due workspace. A loop.run is ALSO triggered
// (cause "new_data") after each successful sync.connection (see handlers.ts), so the loop reasons
// over the just-synced brain. Both triggers are idempotent (per-workspace singletonKey), so a
// new-data trigger and a tick landing together never double-run a workspace. The durable step engine
// lives behind the StepEngine port (src/loop/step-engine.ts); pg-boss is the adapter.
export const QUEUE_LOOP_TICK = "loop.tick";
export const QUEUE_LOOP_RUN = "loop.run";
// M6: the connection health pass. A token-refresh probe per connection that flips a
// failed-refresh source to ACTION_REQUIRED (so its answers degrade honestly). Runs on
// a cron cadence here, alongside (NOT a second scheduler) the M3 sync schedules.
export const QUEUE_CONNECTION_HEALTH = "connection.health";

export const ALL_QUEUES = [
  QUEUE_SYNC_TICK,
  QUEUE_SYNC_CONNECTION,
  QUEUE_SYNC_BACKFILL,
  QUEUE_RAW_SWEEP,
  QUEUE_LOOP_TICK,
  QUEUE_LOOP_RUN,
  QUEUE_CONNECTION_HEALTH,
] as const;

// Cron schedules (tunable defaults). sync.tick every 15 minutes (the re-sync cadence); raw.sweep
// hourly (the hard-TTL backstop). Overridable via env so a deploy can tune without a code change.
export const SYNC_TICK_CRON_DEFAULT = "*/15 * * * *";
export const RAW_SWEEP_CRON_DEFAULT = "0 * * * *";
// loop.tick: the safety-net fan-out on the sync cadence, offset slightly so it lands AFTER the sync
// tick (whose chained per-connection "new_data" loop trigger already covered freshly-synced
// workspaces). Default every 15 minutes at :05 past the quarter (the sync tick is at :00). Tunable.
export const LOOP_TICK_CRON_DEFAULT = "5,20,35,50 * * * *";
// M6 connection.health: every 15 minutes at :10 past the quarter, offset off the
// sync tick (:00) and the insight tick (:05) so the three cadences do not pile up.
export const CONNECTION_HEALTH_CRON_DEFAULT = "10,25,40,55 * * * *";

export function syncTickCron(): string {
  return process.env["COBRAIN_SYNC_TICK_CRON"] ?? SYNC_TICK_CRON_DEFAULT;
}
export function rawSweepCron(): string {
  return process.env["COBRAIN_RAW_SWEEP_CRON"] ?? RAW_SWEEP_CRON_DEFAULT;
}
export function loopTickCron(): string {
  // COBRAIN_INSIGHT_TICK_CRON kept as a back-compat alias so an existing deploy override keeps working
  // through the M4 -> loop rename; COBRAIN_LOOP_TICK_CRON is the new canonical name.
  return (
    process.env["COBRAIN_LOOP_TICK_CRON"] ??
    process.env["COBRAIN_INSIGHT_TICK_CRON"] ??
    LOOP_TICK_CRON_DEFAULT
  );
}
export function connectionHealthCron(): string {
  return process.env["COBRAIN_HEALTH_PASS_CRON"] ?? CONNECTION_HEALTH_CRON_DEFAULT;
}

// Retry / backoff policy for every job (the spirit of the Stafr dispatcher exponential backoff): a
// transient failure (a throttled provider, a brief DB blip) retries with exponential backoff rather
// than dropping the work. A backfill page that defers re-enqueues itself explicitly (not a retry).
export const JOB_RETRY_POLICY = {
  retryLimit: 5,
  retryDelay: 30, // seconds, base
  retryBackoff: true,
} as const;

export interface BossHandle {
  boss: PgBoss;
  stop: () => Promise<void>;
}

// Create + start a pg-boss instance against DATABASE_URL and ensure every queue exists. pg-boss
// creates the `pgboss` schema on start(). Queues are created idempotently (createQueue is a no-op if
// the queue already exists). Returns the started boss + a graceful stop().
export async function createBoss(databaseUrl?: string): Promise<BossHandle> {
  const connectionString = databaseUrl ?? process.env["DATABASE_URL"];
  if (!connectionString) {
    throw new Error("createBoss: DATABASE_URL is required for pg-boss");
  }

  const boss = new PgBoss({ connectionString });
  // Surface pg-boss internal errors instead of crashing the process silently.
  boss.on("error", (e: unknown) => {
    console.error("[loop-svc] pg-boss error:", e instanceof Error ? e.message : e);
  });

  await boss.start();

  // Ensure each queue exists (idempotent). pg-boss v10 requires a queue to be created before send /
  // work / schedule.
  for (const queue of ALL_QUEUES) {
    await boss.createQueue(queue);
  }

  const stop = async (): Promise<void> => {
    // Graceful stop: stop polling for new work, wait for in-flight handlers to finish, then close.
    await boss.stop({ graceful: true, wait: true });
  };

  return { boss, stop };
}

// Register the cron schedules (the durable schedule lives in pg-boss, so a restart resumes the
// cadence). Idempotent: re-scheduling the same queue replaces the prior schedule.
export async function registerSchedules(boss: PgBoss): Promise<void> {
  await boss.schedule(QUEUE_SYNC_TICK, syncTickCron());
  await boss.schedule(QUEUE_RAW_SWEEP, rawSweepCron());
  // The loop.tick safety-net fan-out is scheduled by the StepEngine adapter (LoopOrchestrator.start),
  // alongside its loop.run handler, so the loop owns its own cadence. The chained "new_data" trigger
  // after each sync.connection is the primary, freshness-guaranteeing route.
  // M6: the connection health pass (token-refresh probe -> ACTION_REQUIRED on failure).
  await boss.schedule(QUEUE_CONNECTION_HEALTH, connectionHealthCron());
}
