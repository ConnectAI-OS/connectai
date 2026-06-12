// M4 insight pass wiring (loop-svc). The pg-boss handlers for the two M4 queues:
//   - insight.tick: the cron safety-net. Fans out over workspaces that have at least one EMAIL_THREAD
//     Episode carrying the derived direction signal, enqueuing one insight.pass per workspace.
//   - insight.pass: runs runInsightPass (imported from apps/api, the SAME cross-package relative-import
//     pattern apps/loop-svc/src/sync/live.ts uses for the M1 ingest service) for ONE workspace,
//     inside runWithWorkspace.
//
// SCHEDULE DECISION (the M4 open question, "chained vs separate"): BOTH, deliberately.
//   - PRIMARY: chained after each successful sync.connection (handlers.ts sends an insight.pass for
//     the just-synced workspace), so the pass always sees the FRESH brain (the M3 hook is the sync
//     handler's success path).
//   - SAFETY NET: the insight.tick cron fan-out, offset after the sync tick, so a workspace whose
//     connection did not sync this window (or whose chained send was lost) still gets a periodic pass.
//   Both are idempotent (the (workspaceId, dedupeKey) upsert no-ops), so the double coverage never
//   duplicates a card. Chaining alone would miss a never-syncing-this-window workspace; the cron
//   alone could run a cycle stale; together they are fresh AND complete.
//
// PRIVACY: a job payload carries only { workspaceId }. The fan-out scan reads only Episode workspace
// ids (non-sensitive). No body / subject / address is read or logged here. The pass itself writes
// only derived Insight rows (no ProposedAction).
//
// TENANCY: the fan-out is a global system scan (across workspaces), so it runs WITHOUT an ALS context
// and reads only Episode.workspaceId. Each enqueued insight.pass then runs runInsightPass INSIDE
// runWithWorkspace for its own workspace, so the $extends backstop sees the tenant and workspace B
// can never see workspace A's insights.

import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import { runInsightPass } from "../../api/src/application/insights/run-insight-pass.js";
import { QUEUE_INSIGHT_TICK, QUEUE_INSIGHT_PASS, JOB_RETRY_POLICY } from "./pgboss.js";
import { enqueueProposePas } from "./propose-pass.js";

export interface InsightPassJob {
  workspaceId: string;
}

function info(message: string): void {
  console.log(`[loop-svc] ${message}`);
}
function warn(message: string): void {
  console.warn(`[loop-svc] WARN ${message}`);
}

/**
 * The set of workspaces worth running the insight pass for: those with at least one EMAIL_THREAD
 * Episode that carries the derived direction signal (a pass over a workspace with no such episode
 * does nothing). A global scan over non-sensitive Episode.workspaceId, deduped.
 */
export async function dueInsightWorkspaces(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.episode.findMany({
    where: { kind: "EMAIL_THREAD", lastMessageDirection: { not: null } },
    distinct: ["workspaceId"],
    select: { workspaceId: true },
  });
  return rows.map((r) => r.workspaceId);
}

/** Register the two M4 insight-pass handlers on a started boss. */
export function registerInsightHandlers(boss: PgBoss, prisma: PrismaClient): void {
  // --- insight.tick: fan out one insight.pass per due workspace (the cron safety net) ---
  boss.work<unknown>(QUEUE_INSIGHT_TICK, async () => {
    const workspaceIds = await dueInsightWorkspaces(prisma);
    info(`insight.tick due workspaces: ${workspaceIds.length}`);
    for (const workspaceId of workspaceIds) {
      // singletonKey per workspace so two ticks (or a tick + a chained send) de-dupe the in-flight pass.
      await boss.send(
        QUEUE_INSIGHT_PASS,
        { workspaceId },
        { ...JOB_RETRY_POLICY, singletonKey: `insight:${workspaceId}` },
      );
    }
  });

  // --- insight.pass: run the read-only deterministic pass for ONE workspace ---
  boss.work<InsightPassJob>(QUEUE_INSIGHT_PASS, async ([job]) => {
    const { workspaceId } = job.data;
    try {
      const result = await runInsightPass({ workspaceId, deps: { prisma } });
      info(
        `insight.pass for ${workspaceId}: created ${result.insightsCreated}, ` +
          `skipped-duplicate ${result.insightsSkippedDuplicate} ` +
          `(${Object.entries(result.byType).map(([t, n]) => `${t}=${n}`).join(", ") || "none"})`,
      );
      // CON-27: chain the propose pass so newly detected insights get auto-drafted
      // without requiring the founder to tap "Draft a reply" in the feed.
      // Best-effort: a failed enqueue is logged but does not fail the insight pass.
      try {
        await enqueueProposePas(boss, workspaceId);
      } catch (e) {
        warn(
          `could not enqueue propose pass for workspace ${workspaceId}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    } catch (e) {
      // A pass failure is logged NO-PII (workspaceId + message only) and rethrown so pg-boss retries
      // with backoff; the dedupe makes a retry harmless.
      warn(`insight.pass failed for ${workspaceId}: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    }
  });
}

/**
 * Enqueue the chained insight pass for a workspace whose connection just synced (the PRIMARY,
 * freshness-guaranteeing route). Called from the sync.connection handler success path. singletonKey
 * matches the tick fan-out so the two routes de-dupe.
 */
export async function enqueueInsightPass(boss: PgBoss, workspaceId: string): Promise<void> {
  await boss.send(
    QUEUE_INSIGHT_PASS,
    { workspaceId },
    { ...JOB_RETRY_POLICY, singletonKey: `insight:${workspaceId}` },
  );
}
