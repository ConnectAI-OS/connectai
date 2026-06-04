// Detector 1: Unanswered email (M4, insights-and-queries.md Insight 1). DETERMINISTIC: thread
// direction + a time threshold, no LLM in the trigger.
//
// RULE: fire when the most-recent message is INBOUND (the other party sent last) AND it has sat with
// no reply past the unansweredEmailWindowHours window (default 24h). Because lastMessageDirection is
// the MOST-RECENT message, "no outbound after it" is implied (any owner reply would have flipped the
// thread's last direction to OUTBOUND on the next sync). One finding per qualifying thread.
//
// ENTITY: a resolved external/customer entity is a REFINEMENT (fills relatedEntityId, could nudge
// confidence), NOT a gate: a qualifying thread with no resolved entity still surfaces (the
// conservative rule is about over-spam, not about hiding a real unanswered inbound).
//
// PRIVACY: reads only derived direction/timing + breadcrumb + the optional entity/summary id. The
// observation/rationale are deterministic templates with NO sender name / subject / body.

import { unansweredEmailDedupeKey } from "../dedupe-key.js";
import type { DetectorContext, DetectorFinding, InsightDetector } from "./types.js";
import { hoursBetween, loadThreadEpisodes, resolveRefinement } from "./shared.js";

export const UNANSWERED_EMAIL_INSIGHT_TYPE = "unanswered_email";
const UNANSWERED_EMAIL_CONFIDENCE = 0.9;

export const unansweredEmailDetector: InsightDetector = {
  insightType: UNANSWERED_EMAIL_INSIGHT_TYPE,
  // B1: an unanswered inbound thread is a reply/relationship signal -> Sales.
  pillar: "SALES",

  async detect(ctx: DetectorContext): Promise<DetectorFinding[]> {
    const { workspaceId, now, config, deps } = ctx;
    const windowMs = config.unansweredEmailWindowHours * 60 * 60 * 1000;
    const threshold = new Date(now.getTime() - windowMs);

    const threads = await loadThreadEpisodes({ prisma: deps.prisma, workspaceId });
    const findings: DetectorFinding[] = [];

    for (const thread of threads) {
      // Deterministic rule: last message INBOUND and older than the window.
      if (thread.lastMessageDirection !== "INBOUND") continue;
      if (!(thread.lastMessageAt < threshold)) continue;

      const refinement = await resolveRefinement({
        prisma: deps.prisma,
        workspaceId,
        episodeId: thread.id,
      });

      const hours = hoursBetween(thread.lastMessageAt, now);
      findings.push({
        insightType: UNANSWERED_EMAIL_INSIGHT_TYPE,
        dedupeKey: unansweredEmailDedupeKey(thread.provider, thread.externalId, thread.lastMessageAt),
        observation: `An inbound email thread has had no reply for ${hours}h.`,
        rationale:
          `The most recent message on this thread is inbound and predates the ` +
          `${config.unansweredEmailWindowHours}h reply window, so it is awaiting a response. ` +
          `Open the original via its breadcrumb to review and reply.`,
        confidence: UNANSWERED_EMAIL_CONFIDENCE,
        breadcrumb: thread.breadcrumb,
        externalId: thread.externalId,
        ...(refinement.relatedEntityId ? { relatedEntityId: refinement.relatedEntityId } : {}),
        ...(refinement.citationSummaryId ? { citationSummaryId: refinement.citationSummaryId } : {}),
      });
    }

    return findings;
  },
};
