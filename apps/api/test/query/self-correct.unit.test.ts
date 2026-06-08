// Unit (S3): the self-correcting compile-feedback loop in routeAndAnswer. HERMETIC: the bus
// dispatch, freshness, and the query prisma are mocked; the LLM plan + compose are injected via
// RouterDeps. Proves:
//   - a structured_query that compile-declines (retryFeedback) triggers a re-classify that carries
//     the REAL typed cause back to the builder, and a corrected plan grounds an answer;
//   - if every attempt fails, the router returns an HONEST cause-aware message (never the cryptic
//     "I could not turn that into a supported query." string, never the raw cause);
//   - the raw cause never appears in the surfaced answer.
// No em dashes (CLAUDE.md).
import { describe, expect, it, vi, beforeEach } from "vitest";

const conn = vi.hoisted(() => ({
  brain: [] as Array<{ status: string; connectorType: { key: string } }>,
  provider: [] as Array<{ provider: string; status: string }>,
}));

const dispatchQueryTool = vi.fn();
vi.mock("../../src/application/services/query/tool-bus-binding.js", () => ({
  dispatchQueryTool: (...a: unknown[]) => dispatchQueryTool(...a),
}));
vi.mock("../../src/application/services/query/freshness.js", () => ({
  loadFreshness: async () => ({
    perSource: [],
    asOfClock: new Date("2026-06-08T00:00:00Z"),
    coverage: { earliestCovered: null, backfilling: false },
    pending: false,
    label: "as of last sync",
  }),
}));
vi.mock("../../src/application/services/query/tools/runtime-deps.js", () => ({
  getQueryPrisma: () => ({
    connection: { findMany: async () => conn.brain },
    providerConnection: { findMany: async () => conn.provider },
  }),
}));

const { routeAndAnswer } = await import("../../src/application/services/query/router.js");
import type { RouterDeps } from "../../src/application/services/query/router.js";

const CTX = {
  requestId: "req_s3",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

const STRUCTURED_PLAN = JSON.stringify({
  intent: "trivial",
  steps: [{ tool: "structured_query", args: { source: "episodes", aggregate: { fn: "count" } } }],
});

const BAD_COMPILE = {
  ok: true,
  data: {
    citations: [],
    declined: true,
    reason: "no-grounding",
    detail: "I could not turn that into a supported query.",
    retryFeedback: "orderBy key not in the allowlist for this source",
  },
};

/** RouterDeps that records every classifier user message (to assert the cause is fed back). */
function recordingDeps(): { deps: RouterDeps; classifyUserMsgs: string[] } {
  const classifyUserMsgs: string[] = [];
  const deps: RouterDeps = {
    dispatchLLM: async (input) => {
      if (input.system.includes("query ROUTER")) {
        classifyUserMsgs.push(input.messages[0]!.content);
        return { ok: true, data: { finalText: STRUCTURED_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      return { ok: true, data: { finalText: "You have 5. [sq_agg]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    },
  };
  return { deps, classifyUserMsgs };
}

beforeEach(() => {
  conn.brain = [];
  conn.provider = [{ provider: "GMAIL", status: "READY" }]; // connected, so empty-workspace net is off
  dispatchQueryTool.mockReset();
});

describe("S3 self-correcting compile-feedback loop", () => {
  it("feeds the real compile cause back and grounds on the corrected retry", async () => {
    dispatchQueryTool
      .mockResolvedValueOnce(BAD_COMPILE)
      .mockResolvedValueOnce({
        ok: true,
        data: { citations: [{ id: "sq_agg", statement: "count of episodes: 5" }], declined: false },
      });
    const { deps, classifyUserMsgs } = recordingDeps();
    const result = await routeAndAnswer(CTX, "how many episodes", deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false); // grounded on the retry
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2); // initial + 1 corrected retry
    // The retry classify carried the REAL typed cause; the first attempt did not.
    expect(classifyUserMsgs).toHaveLength(2);
    expect(classifyUserMsgs[0]).not.toContain("orderBy key");
    expect(classifyUserMsgs[1]).toContain("orderBy key not in the allowlist for this source");
  });

  it("after exhausting retries returns an honest cause-aware message, never the cryptic string or the raw cause", async () => {
    // structured_query always compile-declines; the semantic_search fallback finds no match.
    dispatchQueryTool.mockImplementation(async (_ctx: unknown, tool: string) =>
      tool === "structured_query" ? BAD_COMPILE : { ok: true, data: { citations: [], declined: false } },
    );
    const { deps, classifyUserMsgs } = recordingDeps();
    const result = await routeAndAnswer(CTX, "how many episodes", deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    const answer = result.data.answer;
    // Honest, cause-aware (a query-BUILD failure), NOT the cryptic tool string, NOT the raw cause.
    expect(answer).toContain("could not build a query");
    expect(answer).not.toContain("I could not turn that into a supported query");
    expect(answer).not.toContain("orderBy key");
    // Bounded: 1 initial + MAX_QUERY_RETRIES (2) structured_query attempts, then 1 semantic fallback.
    const sqCalls = dispatchQueryTool.mock.calls.filter((c) => c[1] === "structured_query").length;
    expect(sqCalls).toBe(3);
    // classify ran for the initial + 2 retries (the fallback uses a fixed plan, no classify).
    expect(classifyUserMsgs).toHaveLength(3);
  });
});
