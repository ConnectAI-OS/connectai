// Single source of truth for typed-decline copy. The no-grounding case splits on
// whether the workspace has any connected source, so a workspace with connected
// tools is NEVER told "nothing is connected" (that wording conflated an empty
// workspace with a question that simply did not ground). Connection is read from
// the freshness stamp already present on every QueryAnswer (perSource lists every
// Connection row for the workspace). No em dashes (CLAUDE.md).
import type { QueryAnswer } from "@/services/generated/api-types";

export type DeclineReason = NonNullable<QueryAnswer["reason"]>;

/** A workspace has connected sources when the freshness stamp lists at least one. */
export function hasConnectedSources(answer: QueryAnswer): boolean {
  return answer.freshness.perSource.length > 0;
}

/**
 * Copy for a typed decline. `connected` only affects the no-grounding case.
 * no-grounding (and any future/unknown reason, via `default`) falls back to the
 * honest grounding-failure copy rather than rendering blank, preserving the
 * prior runtime fallback if the generated reason union ever widens.
 */
export function declineText(reason: DeclineReason, connected: boolean): string {
  switch (reason) {
    case "coverage-limit":
      return "That falls outside the window ConnectAI has covered so far. Coverage is still extending backward.";
    case "stale":
      return "A source this would draw on needs reconnecting, so I cannot answer it as current.";
    case "ambiguous":
      return "That could mean a few things. Could you narrow the question?";
    case "capability-gap":
      // A source the question needs is not connected. The API answer payload carries the
      // specific provider + connect URL; this is the shell copy + CTA when only the reason
      // is available. Never the generic no-grounding string (that conflates "not connected"
      // with "searched and found nothing").
      return "That needs a source you have not connected yet. Connect it to enable this answer.";
    case "no-grounding":
    default:
      return connected
        ? "I could not find an answer to that in your connected data. Try rephrasing, or ask about something your tools have seen."
        : "Nothing is connected yet. Connect a source to get started.";
  }
}
