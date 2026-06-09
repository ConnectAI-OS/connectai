// Unit (S5): the loop's per-turn COST CEILING. Two things bound a turn's spend, and these tests pin
// both. (a) A HARD per-turn bound: the loop cannot exceed MAX_STEPS iterations (the for-loop), so it
// makes at most MAX_STEPS decider calls + 1 terminal compose call, each capped at its own maxTokens.
// That is a deterministic ceiling on the per-turn LLM spend regardless of the workspace budget. (b) Every
// one of those dispatches is ROUTED THROUGH the same workspace budget gate (checkWorkspaceBudget in
// dispatchLLMCall) the oneshot path uses, so an exhausted/unentitled workspace is denied and the loop
// DEGRADES GRACEFULLY (a denied decider stops the loop; a denied compose declines cleanly), never a crash.
// NOTE: checkWorkspaceBudget is a static gate (a tokenBudget<=0 kill-switch + an optional per-call
// estimate), NOT a running cumulative token counter, so it is the per-call gate + the MAX_STEPS bound
// that ceil the turn, not a decrementing workspace ledger (that ledger is a billing-infra item, out of
// this epic). HERMETIC (the tests inject a denying dispatchLLM to drive the degradation paths). No em
// dashes (CLAUDE.md).
const MAX_STEPS = 6; // mirrors router.ts; the hard per-turn iteration bound.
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
    asOfClock: new Date("2026-06-09T00:00:00Z"),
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
  requestId: "req_s5",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-09T00:00:00Z"),
} as const;

beforeEach(() => {
  conn.brain = [];
  conn.provider = [{ provider: "GMAIL", status: "READY" }];
  dispatchQueryTool.mockReset();
});

describe("S5 cost ceiling: bounded termination + graceful degradation", () => {
  it("a PATHOLOGICAL question (the decider never answers) is bounded: <= MAX_STEPS deciders + 1 compose", async () => {
    // The decider ALWAYS asks for another tool (never {intent:answer}); each dispatch returns NET-NEW
    // content so the no-progress valve cannot stop it early. The per-turn spend MUST still be bounded:
    // at most MAX_STEPS decider calls + 1 terminal compose call, and at most MAX_STEPS tool dispatches.
    let n = 0;
    let llmCalls = 0;
    dispatchQueryTool.mockImplementation(async () => {
      n += 1;
      return { ok: true, data: { citations: [{ id: `c${n}`, statement: `fresh item ${n}` }], declined: false } };
    });
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        llmCalls += 1;
        if (input.system.includes("LOOP MODE")) {
          // never answer: a perpetual call_tool (the injection-maximizing pathological case).
          return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "more" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        return { ok: true, data: { finalText: "composed [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };
    const result = await routeAndAnswer(CTX, "pathological", { deps, loopMode: "loop" });
    expect(result.ok).toBe(true);
    // The REAL per-turn spend bound: the LLM was called at most MAX_STEPS (deciders) + 1 (compose).
    expect(llmCalls).toBeLessThanOrEqual(MAX_STEPS + 1);
    expect(llmCalls).toBeGreaterThan(0);
    // And the tool was dispatched at most MAX_STEPS times, never unbounded.
    expect(dispatchQueryTool.mock.calls.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(dispatchQueryTool.mock.calls.length).toBeGreaterThan(0);
  });

  it("a budget-denied DECIDER dispatch stops the loop gracefully (no tool dispatched, a clean decline)", async () => {
    // Simulates the workspace budget gate (checkWorkspaceBudget) denying the very first decider call.
    // agentStep maps a failed dispatch to {action:'answer'}, so the loop stops; the terminal compose is
    // ALSO denied, so routeAndAnswer returns a clean no-grounding decline, never a crash or a spend.
    const deps: RouterDeps = {
      dispatchLLM: async () => ({ ok: false, error: { code: "BUDGET_EXCEEDED", message: "workspace token budget exhausted" } }),
    };
    const result = await routeAndAnswer(CTX, "anything", { deps, loopMode: "loop" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(dispatchQueryTool).not.toHaveBeenCalled(); // denied before any tool spend
    // The decline carries NO raw error text (the generic typed texture).
    expect(JSON.stringify(result.data)).not.toContain("BUDGET_EXCEEDED");
  });

  it("a budget exhausted MID-loop yields a bounded clean decline (graceful, not a crash or unbounded spend)", async () => {
    // Step 0 grounds real evidence; the budget gate then denies every subsequent dispatch (decider +
    // compose). The loop must terminate and surface a bounded result over the gathered evidence or a
    // clean decline, never spin or throw.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: "grounded thing" }], declined: false } });
    let llmCalls = 0;
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        llmCalls += 1;
        if (input.system.includes("LOOP MODE") && llmCalls === 1) {
          // step 0 decider: gather one tool's evidence.
          return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        // every subsequent call (next decider + compose) is budget-denied.
        return { ok: false, error: { code: "BUDGET_EXCEEDED", message: "exhausted" } };
      },
    };
    const result = await routeAndAnswer(CTX, "two-step but budget dies", { deps, loopMode: "loop" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Bounded: at most the one step-0 tool dispatch ran; the result is a clean decline (compose denied).
    expect(dispatchQueryTool.mock.calls.length).toBeLessThanOrEqual(1);
    expect(result.data.declined).toBe(true);
    expect(JSON.stringify(result.data)).not.toContain("BUDGET_EXCEEDED");
  });
});
