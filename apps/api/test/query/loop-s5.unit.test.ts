// Unit (S5): the loop's COST CEILING is inherited, not bolted on. Every per-step dispatch flows through
// the same workspace budget gate (checkWorkspaceBudget in dispatchLLMCall) the oneshot path uses, and
// MAX_STEPS hard-bounds the step count. These tests prove the two safety properties the S5 spec names:
// (1) a PATHOLOGICAL question (the decider never stops) terminates within MAX_STEPS; (2) the loop
// DEGRADES GRACEFULLY when the budget gate denies a dispatch (a denied decider stops the loop; a denied
// compose declines cleanly), never an unbounded spend or a crash. HERMETIC. No em dashes (CLAUDE.md).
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
  it("a PATHOLOGICAL question (the decider never answers) terminates within MAX_STEPS", async () => {
    // The decider ALWAYS asks for another tool (never {intent:answer}); each dispatch returns NET-NEW
    // content so the no-progress valve cannot stop it early. The loop MUST still terminate at MAX_STEPS.
    let n = 0;
    dispatchQueryTool.mockImplementation(async () => {
      n += 1;
      return { ok: true, data: { citations: [{ id: `c${n}`, statement: `fresh item ${n}` }], declined: false } };
    });
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("LOOP MODE")) {
          // never answer: a perpetual call_tool (the injection-maximizing pathological case).
          return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "more" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        return { ok: true, data: { finalText: "composed [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };
    const result = await routeAndAnswer(CTX, "pathological", { deps, loopMode: "loop" });
    expect(result.ok).toBe(true);
    // MAX_STEPS = 6: the tool was dispatched at most that many times, never unbounded.
    expect(dispatchQueryTool.mock.calls.length).toBeLessThanOrEqual(6);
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

  it("a budget exhausted MID-loop composes over what was already grounded, bounded (graceful, not a crash)", async () => {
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
