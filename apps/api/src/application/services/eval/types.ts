// Eval types (M6, TASK-11). Production-safe (src/) shapes shared by the runner +
// gates + the committed golden set (test/eval/golden-set.ts imports these). Kept in
// src/ so the eval runner/gates/ragas can import them without reaching into test/
// (which the build's rootDir excludes). The golden SET itself (the frozen corpus +
// the fixture binding) lives in test/; only the type vocabulary + the seeded-routing
// table live here.
//
// No em dashes (CLAUDE.md).

export type IntentGroup =
  | "policy"
  | "entity"
  | "temporal"
  | "change"
  | "fact_filter"
  | "staleness";

export type Flavor = "positive" | "decline" | "cross_workspace";

// The decline classes the golden set asserts via `GoldenRow.expectedDecline`. A subset of the
// router's runtime `DECLINE_REASONS` (router.ts): only the classes a golden row pins. S1c adds
// "capability-gap" so a row can assert the S0 named-but-unconnected-provider decline (the router
// emits this reason; the eval vocabulary must be able to express it, else a golden row could not
// distinguish a capability-gap from a generic no-grounding).
export type DeclineClass = "no-grounding" | "coverage-limit" | "stale" | "capability-gap";

export interface ExpectedTool {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface GoldenRow {
  readonly id: string;
  readonly intentGroup: IntentGroup;
  readonly flavor: Flavor;
  readonly phrasing: string;
  readonly workspace: "ws-acme" | "ws-globex";
  readonly expectedTools: readonly ExpectedTool[];
  readonly expectedMembership: readonly string[] | "NOT_FOUND" | "DECLINE";
  readonly expectedDecline?: DeclineClass;
  readonly forbiddenIds?: readonly string[];
}

export interface SeededPlan {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

/**
 * The frozen, seeded routing table per intent group: the deterministic plan the
 * hermetic hard-gate run injects (so intent-routing is asserted against the golden
 * expectation without flaking on local Ollama). The args bind only model-visible
 * fields (never workspaceId / the as_of clock).
 */
export function seededPlanForGroup(group: IntentGroup): SeededPlan {
  switch (group) {
    case "policy":
      return { tool: "lookup_policy", args: { topic: "refund" } };
    case "entity":
      return { tool: "get_entity", args: { name: "initech" } };
    case "temporal":
      return { tool: "as_of", args: { asOf: "2026-04-20T00:00:00Z" } };
    case "change":
      return { tool: "whats_changed", args: { since: "2026-05-01T00:00:00Z" } };
    case "fact_filter":
      return { tool: "semantic_search", args: { query: "Q3 board offsite", topK: 10 } };
    case "staleness":
      return { tool: "find_stale", args: { staleKind: "COLD_LEAD", thresholdDays: 14 } };
    default: {
      const _x: never = group;
      return _x;
    }
  }
}
