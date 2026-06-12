// The insight pass (M4). The scheduled, READ-ONLY proactivity pass: per workspace, run the two
// DETERMINISTIC detectors over the M1 derived brain and persist each finding as an Insight card with
// NO ProposedAction and NO send. Idempotent via a deterministic dedupe key; workspace-scoped via the
// F1 ALS context. "Insight by push, not only pull" (REQ-E4, TASK-12).
//
// ===========================================================================================
// LAYOUT (per the M4 brief's LAYOUT NOTE; M3 landed pg-boss in a net-new app apps/loop-svc, NOT in
// apps/api/src/scheduler as the M4 doc anticipated):
//   - The detectors + this runInsightPass live in apps/api/src/application/insights/* (this dir).
//     loop-svc already imports the M1 ingest service from apps/api via relative TS paths
//     (apps/loop-svc/src/sync/live.ts imports ../../../api/src/application/services/ingest/*), so
//     the insight pass follows the SAME cross-package import pattern: the loop's propose stage imports
//     runInsightPass from ../../../api/src/application/insights/run-insight-pass.js.
//   - As of v0.7 / CON-9 the pg-boss SCHEDULE + per-workspace fan-out are owned by the continuous
//     LoopOrchestrator (apps/loop-svc/src/loop/*): runInsightPass is now the loop's default PROPOSE
//     stage (apps/loop-svc/src/loop/stages.ts), driven on the hybrid trigger (new_data + loop.tick)
//     instead of the retired insight.tick/insight.pass queues. CON-13 (T3) will split the detectors
//     into the loop's reason stage and emit proposed actions; this file is left intact until then.
//
// THREAD-DIRECTION SIGNAL (per implementation step 1):
//   M1 did NOT carry a durable thread-level last-direction / message-count signal (gmail-synthesize
//   knows per-message direction only transiently; the Episode carried occurredAt + breadcrumb +
//   participantsHash but no direction). M4 ADDED the additive, nullable derived columns
//   Episode.lastMessageDirection (enum EpisodeDirection) + Episode.messageCount, derived in the
//   Gmail connector from the same transient per-message { direction, sentAt } that feeds the
//   synthesizer (the raw is then dropped), threaded through LakeRecord -> EpisodeToPersist ->
//   brain-sinks.persistEpisode (which also REFRESHES them on re-sync so a new message advances the
//   signal + the day-bucket dedupe key). occurredAt serves as lastMessageAt. NO raw field was added.
// ===========================================================================================
//
// PRIVACY: persists only the deterministic template observation/rationale + confidence + insightType
// + breadcrumb provenance (via relatedEntity/citationSummary refs); NO raw body / subject / name.

import type { PrismaClient } from "@connectai/database";
import { runWithWorkspace } from "@connectai/database";
import { resolveThresholds, type WorkspaceThresholdOverride } from "./thresholds.js";
import type { DetectorFinding } from "./detectors/types.js";
import { unansweredEmailDetector } from "./detectors/unanswered-email.js";
import { quietThreadDetector } from "./detectors/quiet-thread.js";

export interface InsightPassResult {
  readonly insightsCreated: number;
  readonly insightsSkippedDuplicate: number;
  readonly byType: Record<string, number>;
}

export interface RunInsightPassArgs {
  readonly workspaceId: string;
  /** The pass clock (injected so tests are deterministic; defaults to now). */
  readonly now?: Date;
  readonly deps: { readonly prisma: PrismaClient };
  /** Optional per-workspace threshold override (the future Workspace-config seam). */
  readonly thresholdOverride?: WorkspaceThresholdOverride;
}

/**
 * Run the insight pass for ONE workspace. Resolves thresholds, runs the two registered detectors
 * (unanswered-email first; quiet-thread suppresses any thread the unanswered-email detector already
 * fired this pass, the deterministic de-overlap), and persists each finding via an idempotent upsert
 * keyed on (workspaceId, dedupeKey). update is a NO-OP so a re-run never duplicates and never mutates
 * an existing card. Writes NO ProposedAction. Runs entirely inside runWithWorkspace.
 */
export async function runInsightPass(args: RunInsightPassArgs): Promise<InsightPassResult> {
  const { workspaceId, deps } = args;
  const now = args.now ?? new Date();
  const config = resolveThresholds(args.thresholdOverride);

  return runWithWorkspace(workspaceId, async () => {
    const ctx = { workspaceId, now, config, deps };

    // Detector 1 first; collect its externalIds to de-overlap Detector 2.
    const unanswered = await unansweredEmailDetector.detect(ctx);
    const claimed = new Set(unanswered.map((f) => f.externalId));
    const quiet = await quietThreadDetector.detect({ ...ctx, suppressExternalIds: claimed });

    const findings: DetectorFinding[] = [...unanswered, ...quiet];

    let insightsCreated = 0;
    let insightsSkippedDuplicate = 0;
    const byType: Record<string, number> = {};

    for (const finding of findings) {
      // Idempotent persist. The upsert returns the row either way; to know whether THIS pass created
      // it (vs collided on an existing card), we check existence first within the same workspace
      // scope. The (workspaceId, dedupeKey) unique is the HARD backstop against a concurrent double
      // tick (the upsert no-ops on collision regardless of this read).
      const existing = await deps.prisma.insight.findFirst({
        where: { workspaceId, dedupeKey: finding.dedupeKey },
        select: { id: true },
      });

      await deps.prisma.insight.upsert({
        where: { workspaceId_dedupeKey: { workspaceId, dedupeKey: finding.dedupeKey } },
        update: {}, // NO-OP: never mutate an existing card; re-run never duplicates.
        create: {
          workspaceId,
          insightType: finding.insightType,
          dedupeKey: finding.dedupeKey,
          observation: finding.observation,
          rationale: finding.rationale,
          confidence: finding.confidence,
          ...(finding.relatedEntityId ? { relatedEntityId: finding.relatedEntityId } : {}),
          ...(finding.citationSummaryId ? { citationSummaryId: finding.citationSummaryId } : {}),
          // NO proposedAction / draftPayload / actionType: M4 cards are read-only observations.
        },
      });

      if (existing) {
        insightsSkippedDuplicate++;
      } else {
        insightsCreated++;
        byType[finding.insightType] = (byType[finding.insightType] ?? 0) + 1;
      }
    }

    return { insightsCreated, insightsSkippedDuplicate, byType };
  });
}
