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

const { routeAndAnswer: __routeAndAnswer } = await import("../../src/application/services/query/router.js");
import type { RouterDeps } from "../../src/application/services/query/router.js";

// CON-45: the bounded agent loop is the ONLY execution strategy. S3 self-correction is loop-native: a
// compile decline (retryFeedback) feeds the typed cause to the NEXT decider step via pendingFeedback, so
// a corrected plan can ground on the following step; once evidence is gathered the decider STOPS with
// {"intent":"answer"}. A HARD dispatch error (ok:false) is terminal in the loop (it breaks and declines
// cleanly) — it does NOT re-plan to a fallback tool the way the removed oneshot pipeline did.
const routeAndAnswer = (...args: Parameters<typeof __routeAndAnswer>) =>
  __routeAndAnswer(args[0], args[1], args[2] ?? {});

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

/**
 * RouterDeps that records every DECIDER ROUTING message (to assert the cause is fed back). The loop
 * decider routes structured_query while no evidence is gathered, carrying the prior step's typed cause
 * forward; once evidence is present it STOPS with {"intent":"answer"} so the terminal compose runs.
 */
function recordingDeps(): { deps: RouterDeps; classifyUserMsgs: string[] } {
  const classifyUserMsgs: string[] = [];
  const deps: RouterDeps = {
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        const text = input.messages.map((m) => m.content).join("\n");
        if (text.includes("<<<BEGIN EVIDENCE")) {
          return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        classifyUserMsgs.push(text);
        return { ok: true, data: { finalText: STRUCTURED_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      return { ok: true, data: { finalText: "You have 5. [sq_agg]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    },
  };
  return { deps, classifyUserMsgs };
}

beforeEach(() => {
  // Oneshot is pinned via the wrapped routeAndAnswer (opts.loopMode), not an env var.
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
    const result = await routeAndAnswer(CTX, "how many episodes", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false); // grounded on the retry
    // exactly 2: the loop EXITS on the first grounded retry, it does not run both MAX_QUERY_RETRIES.
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2); // initial + 1 corrected retry
    // The retry classify carried the REAL typed cause; the first attempt did not.
    expect(classifyUserMsgs).toHaveLength(2);
    expect(classifyUserMsgs[0]).not.toContain("orderBy key");
    expect(classifyUserMsgs[1]).toContain("orderBy key not in the allowlist for this source");
    // SUCCESS-path leak invariant: the raw cause never reaches the surfaced answer or citations.
    if (!result.data.declined) {
      expect(result.data.answer).not.toContain("orderBy key");
      for (const c of result.data.citations) expect(c.statement).not.toContain("orderBy key");
    }
  });

  it("a HARD bus dispatch (schema) error is terminal in the loop: it declines cleanly and NEVER leaks the raw cause", async () => {
    // CON-45: a hard dispatch error (ok:false, e.g. INVALID_TOOL_INPUT from the bus's schema validation)
    // BREAKS the loop — unlike a compile decline (retryFeedback), it is not fed back to the decider. The
    // removed oneshot pipeline re-planned to a semantic_search fallback on a dispatch error; the loop does
    // not. The durable invariant is the leak safety: the raw zod message never reaches the answer.
    const findStalePlan = JSON.stringify({
      intent: "trivial",
      steps: [{ tool: "find_stale", args: { staleKind: "NOPE" } }],
    });
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("LOOP MODE")) {
          return { ok: true, data: { finalText: findStalePlan, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        return { ok: true, data: { finalText: "no answer", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };
    dispatchQueryTool.mockImplementation(async (_ctx: unknown, tool: string) =>
      tool === "find_stale"
        ? { ok: false, error: { code: "INVALID_TOOL_INPUT", message: "[raw zod]", statusHint: 400 } }
        : { ok: true, data: { citations: [], declined: false } },
    );
    const result = await routeAndAnswer(CTX, "show cold leads", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A clean decline, never the raw zod message.
    expect(result.data.declined).toBe(true);
    expect(result.data.answer).not.toContain("[raw zod]");
    expect(result.data.answer).not.toContain("INVALID_TOOL_INPUT");
    // The loop BREAKS on the first hard dispatch error: find_stale is dispatched exactly once (no
    // oneshot-style re-plan to a fallback tool).
    const fsCalls = dispatchQueryTool.mock.calls.filter((c) => c[1] === "find_stale").length;
    expect(fsCalls).toBe(1);
  });

  it("when every compile attempt fails the loop returns an honest cause-aware message, never the cryptic string or the raw cause", async () => {
    // structured_query always compile-declines (retryFeedback). The loop feeds the cause forward and
    // re-routes, but bounds out on the no-progress valve (a step after the first that grounds zero
    // net-new citations terminates). The terminal phase returns the honest query-BUILD-failure message.
    dispatchQueryTool.mockImplementation(async (_ctx: unknown, tool: string) =>
      tool === "structured_query" ? BAD_COMPILE : { ok: true, data: { citations: [], declined: false } },
    );
    const { deps, classifyUserMsgs } = recordingDeps();
    const result = await routeAndAnswer(CTX, "how many episodes", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    const answer = result.data.answer;
    // Honest, cause-aware (a query-BUILD failure), NOT the cryptic tool string, NOT the raw cause.
    expect(answer).toContain("could not build a query");
    expect(answer).not.toContain("I could not turn that into a supported query");
    expect(answer).not.toContain("orderBy key");
    // Bounded by the loop's hard MAX_STEPS budget: a compile decline (retryFeedback) is fed forward as
    // progress (not caught by the no-progress valve), so the decider keeps re-routing the corrected plan
    // until the step budget is exhausted, then the terminal phase declines. The cause is fed to each retry.
    const sqCalls = dispatchQueryTool.mock.calls.filter((c) => c[1] === "structured_query").length;
    expect(sqCalls).toBe(6); // MAX_STEPS
    expect(classifyUserMsgs).toHaveLength(6);
    expect(classifyUserMsgs[1]).toContain("orderBy key not in the allowlist for this source");
  });
});
