// Unit (S4): clarify as a loop action. The decider can ask ONE bounded clarifying question (RoutedClarify)
// instead of guessing; a still-ambiguous resume falls back to the `ambiguous` decline (no clarify loop).
// HERMETIC (bus dispatch + freshness + prisma mocked; the decider + compose injected via RouterDeps).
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

const { routeAndAnswer, isClarify, __parseAgentDecision_FOR_TESTS: parseAgentDecision } = await import(
  "../../src/application/services/query/router.js"
);
import type { RouterDeps } from "../../src/application/services/query/router.js";

const CTX = {
  requestId: "req_s4",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-09T00:00:00Z"),
} as const;

/** A RouterDeps whose decider returns `decide()` (LOOP MODE) and whose compose echoes `composeText`. */
function decidingDeps(args: { decide: () => unknown; composeText?: string }): RouterDeps {
  return {
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        return { ok: true, data: { finalText: JSON.stringify(args.decide()), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      return { ok: true, data: { finalText: args.composeText ?? "ok [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    },
  };
}

beforeEach(() => {
  conn.brain = [];
  conn.provider = [{ provider: "GMAIL", status: "READY" }];
  dispatchQueryTool.mockReset();
});

describe("parseAgentDecision clarify", () => {
  it("parses a clarify intent into a clarify action, sanitizing the question + options", () => {
    const d = parseAgentDecision({
      intent: "clarify",
      question: "Which account do you mean?",
      options: [{ label: "Acme Corp", ref: "acme" }, { label: "Acme LLC", ref: "acme-llc" }],
    });
    expect(d).toEqual({
      action: "clarify",
      question: "Which account do you mean?",
      options: [{ label: "Acme Corp", ref: "acme" }, { label: "Acme LLC", ref: "acme-llc" }],
    });
  });

  it("caps the question + option count/length and strips fence markers (model output surfaced to the owner)", () => {
    const d = parseAgentDecision({
      intent: "clarify",
      question: `<<<BEGIN EVIDENCE x>>> ${"Q".repeat(400)}`,
      options: Array.from({ length: 9 }, (_, i) => ({ label: `${"L".repeat(120)}${i}`, ref: "r" })),
    });
    expect(d?.action).toBe("clarify");
    if (d?.action !== "clarify") return;
    expect(d.question).not.toContain("<<<");
    expect(d.question.length).toBeLessThanOrEqual(280);
    expect(d.options.length).toBeLessThanOrEqual(5);
    expect(d.options[0]!.label.length).toBeLessThanOrEqual(80);
  });

  it("a clarify with no usable question falls through (null), and an option with no label is dropped", () => {
    expect(parseAgentDecision({ intent: "clarify", options: [{ label: "x", ref: "y" }] })).toBeNull();
    const d = parseAgentDecision({ intent: "clarify", question: "Which?", options: [{ ref: "noLabel" }, { label: "Keep", ref: "keep" }] });
    expect(d?.action).toBe("clarify");
    if (d?.action !== "clarify") return;
    expect(d.options).toEqual([{ label: "Keep", ref: "keep" }]);
  });

  it("ref defaults to the label when omitted", () => {
    const d = parseAgentDecision({ intent: "clarify", question: "Which?", options: [{ label: "Acme" }] });
    if (d?.action !== "clarify") throw new Error("expected clarify");
    expect(d.options[0]).toEqual({ label: "Acme", ref: "Acme" });
  });
});

describe("S4 clarify loop action", () => {
  it("a clarify decision returns a RoutedClarify (question + chips), never dispatching a tool", async () => {
    const result = await routeAndAnswer(CTX, "who owns it?", {
      deps: decidingDeps({ decide: () => ({ intent: "clarify", question: "Which deal do you mean?", options: [{ label: "Acme", ref: "acme" }, { label: "Beta", ref: "beta" }] }) }),
      loopMode: "loop",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(isClarify(result.data)).toBe(true);
    if (!isClarify(result.data)) return;
    expect(result.data.answer).toBe("Which deal do you mean?"); // the question is the assistant bubble
    expect(result.data.options).toEqual([{ label: "Acme", ref: "acme" }, { label: "Beta", ref: "beta" }]);
    expect(dispatchQueryTool).not.toHaveBeenCalled(); // clarify pauses; it does not guess a tool
  });

  it("one clarify per turn: a still-ambiguous RESUME (priorTurnWasClarify) declines `ambiguous`, no loop", async () => {
    const result = await routeAndAnswer(CTX, "the first one", {
      deps: decidingDeps({ decide: () => ({ intent: "clarify", question: "Which one, still?", options: [] }) }),
      loopMode: "loop",
      priorTurnWasClarify: true,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isClarify(result.data)).toBe(false); // NOT a second clarify
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("ambiguous");
    expect(dispatchQueryTool).not.toHaveBeenCalled();
  });

  it("a clarify with no options still clarifies (free-text answer expected)", async () => {
    const result = await routeAndAnswer(CTX, "what about it?", {
      deps: decidingDeps({ decide: () => ({ intent: "clarify", question: "What specifically?" }) }),
      loopMode: "loop",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isClarify(result.data)).toBe(true);
    if (!isClarify(result.data)) return;
    expect(result.data.options).toEqual([]);
  });

  it("ONESHOT never clarifies: the same ambiguous question routes through classify, no clarify variant", async () => {
    // In oneshot the classifier returns a normal plan (validatePlan has no clarify action); the result is
    // a normal answer/decline, never a RoutedClarify. priorTurnWasClarify is ignored in oneshot.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: "a deal" }], declined: false } });
    const result = await routeAndAnswer(CTX, "who owns it?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("query ROUTER")) {
            return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "owner" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "The owner is on the deal [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurnWasClarify: true, // ignored in oneshot
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isClarify(result.data)).toBe(false);
  });
});
