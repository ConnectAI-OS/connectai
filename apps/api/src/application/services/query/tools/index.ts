// Register wiring for the 9 REAL apps/api query-tool bodies (M2 + agent-data-access).
//
// The bodies live in apps/api (they need the F1-scoped prisma + the
// embed/dispatchLLMCall chokepoints, which @connectai/tool-bus does not depend
// on), and are registered into the shared tool-bus registry at boot, exactly
// like the gmail-live `answerQuestionTool` pattern.
//
// REGISTER APPROACH (documented, chosen = doc option (a)): boot does NOT call
// `registerAllTools()` (which would register the `queries.ts` `stubQueryExecute`
// query tools). Instead boot calls `registerActionTools()` (the 2 write actions
// only) + `registerQueryToolBodies()` (these 9 real bodies). The names match the
// tool-bus stubs, so the model surface is unchanged; the registered body is the
// REAL one, exactly once, with no duplicate-registration throw (the stub is
// never registered). The `answerQuestionTool` registration is dropped (its
// keyword-only path is subsumed by `semantic_search` + `query_facts` under the
// router).

import { registerToolIfAbsent, type ToolMetadata } from "@connectai/tool-bus";
import { semanticSearchToolBody } from "./semantic-search.js";
import { queryFactsToolBody } from "./query-facts.js";
import { getEntityToolBody } from "./get-entity.js";
import { getEntityHistoryToolBody } from "./get-entity-history.js";
import { whatsChangedToolBody } from "./whats-changed.js";
import { asOfToolBody } from "./as-of.js";
import { findStaleToolBody } from "./find-stale.js";
import { lookupPolicyToolBody } from "./lookup-policy.js";
import { structuredQueryToolBody } from "./structured-query.js";
import { recentActivityToolBody } from "./recent-activity.js";

/** The 9 real query-tool bodies (the model-visible names match the spec vocabulary). */
export const QUERY_TOOL_BODIES: readonly ToolMetadata[] = [
  semanticSearchToolBody,
  queryFactsToolBody,
  getEntityToolBody,
  getEntityHistoryToolBody,
  whatsChangedToolBody,
  asOfToolBody,
  findStaleToolBody,
  lookupPolicyToolBody,
  structuredQueryToolBody,
];

/** The model-visible names of the 9 query tools (the router's fixed vocabulary). */
export const QUERY_TOOL_NAMES: readonly string[] = QUERY_TOOL_BODIES.map(
  (t) => t.name,
);

/**
 * INTERNAL query-tool bodies (CON-26): registered + dispatchable through the bus, but DELIBERATELY
 * NOT in QUERY_TOOL_NAMES (the classifier vocabulary) or QUERY_TOOL_BODIES. The router dispatches
 * `recent_activity` deterministically as a broad-temporal recency FALLBACK; keeping it out of the
 * model-visible vocabulary means it cannot shift the local classifier's tool routing on the
 * blessed scenarios. The registration drift test asserts the vocabulary stays exactly the 9.
 */
export const INTERNAL_QUERY_TOOL_BODIES: readonly ToolMetadata[] = [
  recentActivityToolBody,
];

/**
 * Register the 9 real query-tool bodies. Idempotent for the boot path (a second
 * buildServer in tests is a no-op via registerToolIfAbsent). The boot path calls
 * this INSTEAD of registerAllTools(), so the `queries.ts` stub query tools are
 * never registered and the name `semantic_search` (etc.) resolves to the REAL
 * apps/api body. The boot ORDER (this before anything else that could register a
 * query tool) is what guarantees the real body wins; the registration drift test
 * (registration.unit.test.ts) asserts the names + closed-schema guard.
 */
export function registerQueryToolBodies(): void {
  for (const meta of QUERY_TOOL_BODIES) {
    registerToolIfAbsent(meta);
  }
  // CON-26: also register the internal, NON-vocabulary bodies (recent_activity) so the router can
  // dispatch them through the bus. registerToolIfAbsent keeps this idempotent across re-boots.
  for (const meta of INTERNAL_QUERY_TOOL_BODIES) {
    registerToolIfAbsent(meta);
  }
}
