// Unit (S3): multi-turn threading. priorTurns (WEB-ONLY, server-populated) is threaded as chat history
// into the loop decider AND the compose so a referent resolves; oneshot IGNORES it (parity); the
// per-attribute boundary still declines WITH prior turns present. HERMETIC (bus dispatch + freshness +
// prisma mocked; the decider + compose injected via RouterDeps). No em dashes (CLAUDE.md).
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

const {
  routeAndAnswer,
  __priorTurnMessages_FOR_TESTS: priorTurnMessages,
  __PRIOR_TURNS_MAX_FOR_TESTS: PRIOR_TURNS_MAX,
} = await import("../../src/application/services/query/router.js");
import type { RouterDeps, ChatTurn } from "../../src/application/services/query/router.js";

const CTX = {
  requestId: "req_s3",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

type Captured = { system: string; messages: Array<{ role: string; content: string }> };

/**
 * A deps that drives a single-hop loop (semantic_search then answer) and CAPTURES the decider's
 * step-1 call and the compose call (system + messages), so a test can assert prior-turn threading.
 */
function capturingDeps(opts: { composeText?: string; firstPlan?: unknown }): {
  deps: RouterDeps;
  decider1: () => Captured | null;
  compose: () => Captured | null;
} {
  const searchPlan = opts.firstPlan ?? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
  let m = 0;
  let decider1: Captured | null = null;
  let compose: Captured | null = null;
  const deps: RouterDeps = {
    dispatchLLM: async (input) => {
      const captured: Captured = { system: input.system, messages: input.messages.map((mm) => ({ role: mm.role, content: mm.content })) };
      if (input.system.includes("LOOP MODE")) {
        m += 1;
        if (m === 2) decider1 = captured;
        return { ok: true, data: { finalText: JSON.stringify(m === 1 ? searchPlan : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      if (input.system.includes("query ROUTER")) {
        // oneshot classifier
        return { ok: true, data: { finalText: JSON.stringify(searchPlan), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      compose = captured;
      return { ok: true, data: { finalText: opts.composeText ?? "ok [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    },
  };
  return { deps, decider1: () => decider1, compose: () => compose };
}

const PRIOR: ChatTurn[] = [
  { question: "how many meetings do I have", answer: "You have 5 meetings." },
  { question: "what are their titles", answer: "Standup, Review, 1:1, Planning, Sync." },
];

beforeEach(() => {
  conn.brain = [];
  conn.provider = [];
  dispatchQueryTool.mockReset();
  dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: "a meeting" }], declined: false } });
});

describe("priorTurnMessages helper", () => {
  it("emits user-then-assistant per turn; empty in -> empty out", () => {
    expect(priorTurnMessages([])).toEqual([]);
    const msgs = priorTurnMessages([{ question: "q1", answer: "a1" }]);
    expect(msgs).toEqual([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
    ]);
  });

  it("caps to the last PRIOR_TURNS_MAX turns", () => {
    const many: ChatTurn[] = Array.from({ length: PRIOR_TURNS_MAX + 4 }, (_, i) => ({ question: `q${i}`, answer: `a${i}` }));
    const msgs = priorTurnMessages(many);
    expect(msgs).toHaveLength(PRIOR_TURNS_MAX * 2);
    // The FIRST kept turn is the (length - MAX)th, not q0.
    expect(msgs[0]!.content).toBe(`q${many.length - PRIOR_TURNS_MAX}`);
    expect(msgs[msgs.length - 1]!.content).toBe(`a${many.length - 1}`);
  });

  it("caps each message to PRIOR_TURN_MAX_CHARS with a truncation marker", () => {
    const long = "Z".repeat(2000);
    const msgs = priorTurnMessages([{ question: "short", answer: long }]);
    expect(msgs[0]!.content).toBe("short");
    expect(msgs[1]!.content).not.toContain("Z".repeat(2000));
    expect(msgs[1]!.content.endsWith(" ...")).toBe(true);
    expect(msgs[1]!.content.length).toBeLessThan(1100);
  });
});

describe("S3 multi-turn threading", () => {
  it("LOOP: prior turns are threaded into the decider as chat history before the current step", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const cap = capturingDeps({});
    await routeAndAnswer(CTX, "what about last week", { deps: cap.deps, loopMode: "loop", priorTurns: PRIOR });

    const d = cap.decider1();
    expect(d).not.toBeNull();
    // The prior question + answer appear as their own history messages, BEFORE the current step's user msg.
    const contents = d!.messages.map((mm) => mm.content);
    expect(contents.some((c) => c.includes("how many meetings do I have"))).toBe(true);
    expect(contents.some((c) => c.includes("Standup, Review, 1:1, Planning, Sync."))).toBe(true);
    // The LAST message is the current decider step (carries today's date / the current question).
    expect(d!.messages[d!.messages.length - 1]!.content).toContain("what about last week");
    // Roles alternate user/assistant per prior turn, in order (turn 1 then turn 2).
    expect(d!.messages[0]).toEqual({ role: "user", content: "how many meetings do I have" });
    expect(d!.messages[1]).toEqual({ role: "assistant", content: "You have 5 meetings." });
    expect(d!.messages[2]).toEqual({ role: "user", content: "what are their titles" });
    expect(d!.messages[3]).toEqual({ role: "assistant", content: "Standup, Review, 1:1, Planning, Sync." });
  });

  it("LOOP: prior turns + the referent addendum reach the compose (referent legibility)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const cap = capturingDeps({ composeText: "Those are the titles of your 5 meetings [c1]" });
    await routeAndAnswer(CTX, "what are their times", { deps: cap.deps, loopMode: "loop", priorTurns: PRIOR });

    const c = cap.compose();
    expect(c).not.toBeNull();
    expect(c!.system).toContain("CONVERSATION:"); // the REFERENT_ADDENDUM is appended
    const contents = c!.messages.map((mm) => mm.content);
    expect(contents.some((cc) => cc.includes("how many meetings do I have"))).toBe(true);
    // The current question + evidence are the LAST message.
    expect(c!.messages[c!.messages.length - 1]!.content).toContain("what are their times");
  });

  it("ONESHOT ignores prior turns: no history in compose, system byte-identical (parity)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const cap = capturingDeps({});
    await routeAndAnswer(CTX, "what about last week", { deps: cap.deps, priorTurns: PRIOR }); // no loopMode -> oneshot

    const c = cap.compose();
    expect(c).not.toBeNull();
    // No prior-turn history, no referent addendum: the compose is exactly the single-turn shape.
    expect(c!.system).not.toContain("CONVERSATION:");
    expect(c!.messages).toHaveLength(1);
    expect(c!.messages.map((mm) => mm.content).some((cc) => cc.includes("how many meetings do I have"))).toBe(false);
  });

  it("boundary-crossing: an amount turn declines capability-gap EVEN WITH prior turns present", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const amountPlan = { intent: "trivial", steps: [{ tool: "structured_query", args: { source: "episodes", aggregate: { fn: "sum", field: "amount" } } }] };
    const result = await routeAndAnswer(CTX, "what are they worth", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify(amountPlan), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "They are worth $9,999 [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      loopMode: "loop",
      priorTurns: PRIOR,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("amounts");
    expect(result.data.answer).not.toContain("9,999");
  });
});
