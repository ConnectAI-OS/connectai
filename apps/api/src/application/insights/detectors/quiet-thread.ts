// Detector 2: Quiet thread (M4, insights-and-queries.md Insight 2). DETERMINISTIC: a previously-
// active thread that went silent, in EITHER direction.
//
// RULE: fire when messageCount > 1 (the thread WAS active) AND lastMessageAt is older than the
// quietThreadWindowDays window (default 5 days), with no new message since. This is the direction-
// AGNOSTIC stall, distinct from Detector 1 (which fires only on an unanswered INBOUND last message):
// a thread where the OWNER sent last and it went quiet is a quiet thread, not an unanswered email.
//
// DE-OVERLAP: to avoid double-surfacing a thread that is both inbound-unanswered AND quiet, the pass
// passes the set of externalIds already firing Detector 1 this pass; this detector SUPPRESSES those
// (the unanswered-email card is the more actionable one). The suppression is by externalId, applied
// here so the detector stays the single owner of its own rule. One finding per qualifying thread.
//
// PRIVACY: derived timing + count + breadcrumb only; deterministic template, no name / subject / body.

import { quietThreadDedupeKey } from "../dedupe-key.js";
import type { DetectorContext, DetectorFinding, InsightDetector } from "./types.js";
import { daysBetween, loadThreadEpisodes, resolveRefinement } from "./shared.js";

export const QUIET_THREAD_INSIGHT_TYPE = "quiet_thread";
const QUIET_THREAD_CONFIDENCE = 0.8;

/** A quiet-thread detector that suppresses any externalId already claimed by a higher-priority pass. */
export interface QuietThreadDetector extends InsightDetector {
  detect(ctx: DetectorContext & { suppressExternalIds?: ReadonlySet<string> }): Promise<DetectorFinding[]>;
}

export const quietThreadDetector: QuietThreadDetector = {
  insightType: QUIET_THREAD_INSIGHT_TYPE,
  // B1: a thread that went quiet is an operational follow-up signal -> Ops.
  pillar: "OPS",

  async detect(
    ctx: DetectorContext & { suppressExternalIds?: ReadonlySet<string> },
  ): Promise<DetectorFinding[]> {
    const { workspaceId, now, config, deps } = ctx;
    const suppress = ctx.suppressExternalIds ?? new Set<string>();
    const windowMs = config.quietThreadWindowDays * 24 * 60 * 60 * 1000;
    const threshold = new Date(now.getTime() - windowMs);

    const threads = await loadThreadEpisodes({ prisma: deps.prisma, workspaceId });
    const findings: DetectorFinding[] = [];

    for (const thread of threads) {
      // De-overlap: the unanswered-email card already covers this thread this pass.
      if (suppress.has(thread.externalId)) continue;
      // Deterministic rule: previously active (> 1 message) and silent past the window.
      if ((thread.messageCount ?? 0) <= 1) continue;
      if (!(thread.lastMessageAt < threshold)) continue;

      const refinement = await resolveRefinement({
        prisma: deps.prisma,
        workspaceId,
        episodeId: thread.id,
      });

      const days = daysBetween(thread.lastMessageAt, now);
      findings.push({
        insightType: QUIET_THREAD_INSIGHT_TYPE,
        dedupeKey: quietThreadDedupeKey(thread.provider, thread.externalId, thread.lastMessageAt),
        observation: `A previously-active thread has been quiet for ${days} days.`,
        rationale:
          `This thread had more than one message and has had no activity in either direction for ` +
          `over ${config.quietThreadWindowDays} days, so it may have stalled. ` +
          `Open the original via its breadcrumb to decide whether to follow up.`,
        confidence: QUIET_THREAD_CONFIDENCE,
        breadcrumb: thread.breadcrumb,
        externalId: thread.externalId,
        ...(refinement.relatedEntityId ? { relatedEntityId: refinement.relatedEntityId } : {}),
        ...(refinement.citationSummaryId ? { citationSummaryId: refinement.citationSummaryId } : {}),
      });
    }

    return findings;
  },
};
