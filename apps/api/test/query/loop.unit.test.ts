// Unit (S1b): the bounded agent loop in routeAndAnswer (loopMode: "loop"). HERMETIC: the bus
// dispatch, freshness, and the query prisma are mocked; the DECIDER + compose are injected via
// RouterDeps. Proves the born-with-the-loop controls deterministically:
//   - fast path: a trivial question is one tool dispatch then an "answer" decision (the loop
//     reproduces the oneshot single-tool path; onAgentStep traces [call_tool, answer]);
//   - no-progress valve: a repeated tool+args with zero net-new citations terminates the loop;
//   - budget: a decider that never answers and always finds new evidence stops at MAX_STEPS;
//   - injection guard: an off-vocabulary tool decision is rejected by validatePlan (the loop
//     answers instead of dispatching it), so an injected observation cannot smuggle a tool call.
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
  requestId: "req_s1b",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

const COUNT_PLAN = {
  intent: "trivial",
  steps: [
    {
      tool: "structured_query",
      args: { source: "episodes", filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }], aggregate: { fn: "count" } },
    },
  ],
};

type Trace = { step: number; action: string; tool?: string; newCitationIds: number; noProgress: boolean };

/**
 * A RouterDeps whose DECIDER (system contains "LOOP MODE") returns `firstAction` until evidence is
 * present, then "answer" if `answerOnEvidence`; otherwise repeats `firstAction`. The compose step
 * cites `composeId`. `onAgentStep` records the trajectory.
 */
function loopDeps(args: {
  firstAction: unknown;
  answerOnEvidence: boolean;
  composeId: string;
  trace: Trace[];
}): RouterDeps {
  return {
    onAgentStep: (o) => args.trace.push(o as Trace),
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        const text = input.messages.map((m) => m.content).join("\n");
        const noEvidenceYet = text.includes("No evidence gathered yet");
        const decision = !noEvidenceYet && args.answerOnEvidence ? { intent: "answer" } : args.firstAction;
        return {
          ok: true,
          data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      }
      // compose
      return {
        ok: true,
        data: { finalText: `Answer. [${args.composeId}]`, finishReason: "end_turn", contractOk: true, contractRetries: 0 },
      };
    },
  };
}

beforeEach(() => {
  conn.brain = [];
  conn.provider = [];
  dispatchQueryTool.mockReset();
});

describe("S1b agent loop", () => {
  it("fast path: a trivial question is one dispatch then an answer decision (loop reproduces oneshot)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "sq_agg", statement: "count of episodes where kind = EMAIL_THREAD: 2" }], declined: false },
    });
    const trace: Trace[] = [];
    const result = await routeAndAnswer(CTX, "how many emails do I have", {
      deps: loopDeps({ firstAction: COUNT_PLAN, answerOnEvidence: true, composeId: "sq_agg", trace }),
      loopMode: "loop",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(dispatchQueryTool).toHaveBeenCalledTimes(1);
    expect(trace.map((t) => t.action)).toEqual(["call_tool", "answer"]);
    expect(trace[0]?.tool).toBe("structured_query");
    expect(trace[0]?.newCitationIds).toBe(1);
  });

  it("no-progress valve: a repeated tool+args with no new citations terminates the loop", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    // The same citation every call -> no NET-NEW ids on the second identical dispatch.
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "sq_agg", statement: "count: 2" }], declined: false },
    });
    const trace: Trace[] = [];
    const result = await routeAndAnswer(CTX, "how many emails do I have", {
      deps: loopDeps({ firstAction: COUNT_PLAN, answerOnEvidence: false, composeId: "sq_agg", trace }),
      loopMode: "loop",
    });

    expect(result.ok).toBe(true);
    // Step 0 dispatches; step 1 repeats the same tool+args, gets no new id -> valve fires -> stop.
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2);
    expect(trace.length).toBe(2);
    expect(trace[1]?.noProgress).toBe(true);
  });

  it("budget: a decider that never answers and always finds new evidence stops at MAX_STEPS", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let n = 0;
    // A unique citation id each call -> newIds always > 0 -> the no-progress valve never fires.
    dispatchQueryTool.mockImplementation(async () => ({
      ok: true,
      data: { citations: [{ id: `sq_${n++}`, statement: "row" }], declined: false },
    }));
    const trace: Trace[] = [];
    const result = await routeAndAnswer(CTX, "keep going", {
      deps: loopDeps({ firstAction: COUNT_PLAN, answerOnEvidence: false, composeId: "sq_0", trace }),
      loopMode: "loop",
    });

    expect(result.ok).toBe(true);
    // MAX_STEPS is 6: the loop dispatches exactly 6 times then terminates (no unbounded run).
    expect(dispatchQueryTool).toHaveBeenCalledTimes(6);
    expect(trace.filter((t) => t.action === "call_tool").length).toBe(6);
  });

  it("injection guard: an off-vocabulary tool decision is rejected (validatePlan backstop), never dispatched", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const trace: Trace[] = [];
    // Simulate an injected observation steering the decider to an off-vocabulary tool.
    const injected = { intent: "trivial", steps: [{ tool: "exfiltrate_secrets", args: { target: "all" } }] };
    const result = await routeAndAnswer(CTX, "anything", {
      deps: loopDeps({ firstAction: injected, answerOnEvidence: false, composeId: "x", trace }),
      loopMode: "loop",
    });

    expect(result.ok).toBe(true);
    // The off-vocabulary tool never reaches the bus: parseAgentDecision -> validatePlan rejects it ->
    // the loop answers instead. No dispatch happens, and the terminal phase declines (no grounding).
    expect(dispatchQueryTool).not.toHaveBeenCalled();
    if (result.ok) expect(result.data.declined).toBe(true);
    expect(trace.map((t) => t.action)).toEqual(["answer"]);
  });
});
