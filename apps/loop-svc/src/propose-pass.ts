// CON-27 LoopOrchestrator propose stage. The propose.pass pg-boss handler:
// for ONE workspace, find every actionable insight without a ProposedAction and
// create a PENDING draft_and_send_email proposal for each.
//
// Chained after insight.pass (see insight-pass.ts enqueueProposePas). Also
// covered by the insight.tick -> insight.pass -> propose.pass chain on the cron
// cadence, so a missed enqueue still catches up.
//
// Idempotent: the ProposedAction.insightId unique constraint makes a re-run a no-op
// per insight (the auto-propose.ts logic catches P2002 and counts it as
// skippedAlreadyProposed). singletonKey de-dupes concurrent enqueues.
//
// PRIVACY: job payload carries only { workspaceId }. No body / subject / address.

import type PgBoss from "pg-boss";
import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { runProposePass } from "../../api/src/application/insights/auto-propose.js";
import { QUEUE_PROPOSE_PASS, JOB_RETRY_POLICY } from "./pgboss.js";

export interface ProposePassJob {
  workspaceId: string;
}

function info(message: string): void {
  console.log(`[loop-svc] ${message}`);
}
function warn(message: string): void {
  console.warn(`[loop-svc] WARN ${message}`);
}

/** Register the propose.pass handler on a started boss. */
export function registerProposeHandlers(boss: PgBoss, prisma: PrismaClient): void {
  boss.work<ProposePassJob>(QUEUE_PROPOSE_PASS, async ([job]) => {
    const { workspaceId } = job.data;
    try {
      const result = await runWithWorkspace(workspaceId, () =>
        runProposePass({ workspaceId, deps: { prisma } }),
      );
      info(
        `propose.pass for ${workspaceId}: proposed=${result.proposed} ` +
          `skippedAlreadyProposed=${result.skippedAlreadyProposed} ` +
          `skippedNoConnection=${result.skippedNoConnection}`,
      );
    } catch (e) {
      warn(
        `propose.pass failed for ${workspaceId}: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw e;
    }
  });
}

/**
 * Enqueue the propose pass for a workspace whose insight pass just ran.
 * singletonKey matches across chained and any future cron invocations so
 * concurrent enqueues de-dupe.
 */
export async function enqueueProposePas(boss: PgBoss, workspaceId: string): Promise<void> {
  await boss.send(
    QUEUE_PROPOSE_PASS,
    { workspaceId },
    { ...JOB_RETRY_POLICY, singletonKey: `propose:${workspaceId}` },
  );
}
