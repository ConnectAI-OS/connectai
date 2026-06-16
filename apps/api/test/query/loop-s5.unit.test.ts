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
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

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

const { routeAndAnswer, __hasReferentialCue_FOR_TESTS: hasReferentialCue } = await import("../../src/application/services/query/router.js");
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

afterEach(() => {
  delete process.env["QUERY_LOOP_MODE"];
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
    const result = await routeAndAnswer(CTX, "pathological", { deps });
    expect(result.ok).toBe(true);
    // The REAL per-turn spend bound: the LLM was called at most MAX_STEPS (deciders) + 1 (compose).
    expect(llmCalls).toBeLessThanOrEqual(MAX_STEPS + 1);
    expect(llmCalls).toBeGreaterThan(0);
    // And the tool was dispatched at most MAX_STEPS times, never unbounded.
    expect(dispatchQueryTool.mock.calls.length).toBeLessThanOrEqual(MAX_STEPS);
    expect(dispatchQueryTool.mock.calls.length).toBeGreaterThan(0);
  });

  it("resume retrieval fallback: a resume semantic_search that grounds nothing retries with the prior question", async () => {
    // The decider builds a pronoun query ("their titles") that grounds NOTHING; the loop must retry ONCE
    // with the most recent prior turn's QUESTION ("how many meetings...") as a clean semantic_search,
    // which DOES ground. dispatchQueryTool(ctx, tool, args) -> key the result on args.query.
    dispatchQueryTool.mockImplementation(async (...a: unknown[]) => {
      const args = a[2] as { query?: string };
      const q = args?.query ?? "";
      if (q.includes("how many meetings")) return { ok: true, data: { citations: [{ id: "c1", statement: "Product Review: Q3 roadmap" }], declined: false } };
      return { ok: true, data: { citations: [], declined: false } }; // the pronoun query grounds nothing
    });
    let m = 0;
    const result = await routeAndAnswer(CTX, "what are their titles?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            const decision = m === 1 ? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "their titles" } }] } : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "Product Review: Q3 roadmap [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [{ question: "how many meetings do I have over the next two weeks", answer: "You have 3 meetings." }],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The fallback fired: dispatchQueryTool was called TWICE (the pronoun query, then the prior-question retry).
    expect(dispatchQueryTool.mock.calls.length).toBe(2);
    expect((dispatchQueryTool.mock.calls[1]![2] as { query?: string }).query).toContain("how many meetings");
    // And the fallback grounded, so the turn is NOT a no-grounding decline.
    expect(result.data.declined).toBe(false);
  });

  it("the fallback does NOT fire on a NON-resume turn (no prior turns), even when nothing grounds", async () => {
    // Non-resume (priorTurns empty): even if semantic_search grounds nothing, no fallback retry. Pins the
    // `priorTurns.length > 0` leg of the guard.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    let m = 0;
    await routeAndAnswer(CTX, "anything", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] } : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [], // NON-resume
    });
    expect(dispatchQueryTool.mock.calls.length).toBe(1); // no fallback retry
  });

  it("the fallback does NOT fire on a resume turn that ALREADY grounded in-loop (suppressed by acc.citations)", async () => {
    // Pins the `acc.citations.length === 0` leg of the terminal-fallback guard: a RESUME turn whose in-loop
    // semantic_search DID ground must NOT issue the extra prior-question retrieval (it would be wasted work
    // and could append off-topic prior-question citations). A mutation dropping the acc.citations===0
    // condition would fire a second dispatch here and fail this test.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: "Quarterly Planning offsite" }], declined: false } });
    let m = 0;
    const result = await routeAndAnswer(CTX, "what are their titles?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            // step 0 retrieves (grounds c1), step 1 answers.
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "their titles" } }] } : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "Quarterly Planning offsite [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [{ question: "how many meetings do I have over the next two weeks", answer: "You have 3 meetings." }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The in-loop semantic_search already grounded, so the terminal fallback is suppressed: exactly ONE dispatch.
    expect(dispatchQueryTool.mock.calls.length).toBe(1);
    expect(result.data.declined).toBe(false);
  });

  it("the fallback does NOT fire after a tool DISPATCH ERROR on a resume turn (the !dispatchError guard)", async () => {
    // Pins the `!dispatchError` leg: a tool dispatch error (the bus rejecting the args) sets dispatchError
    // and breaks the loop, and that path keeps its OWN typed texture. The terminal fallback must NOT fire
    // (it would mask the dispatch error as an ordinary no-grounding retry), so dispatchQueryTool is called
    // exactly once (the failed dispatch), never a second prior-question retry.
    dispatchQueryTool.mockResolvedValue({ ok: false, error: { code: "RUNTIME_ERROR_INVALID_TOOL_INPUT", message: "bus rejected args" } });
    let m = 0;
    const result = await routeAndAnswer(CTX, "what are their titles?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? { intent: "trivial", steps: [{ tool: "structured_query", args: { source: "episodes" } }] } : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [{ question: "how many meetings do I have over the next two weeks", answer: "You have 3 meetings." }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // dispatchError suppressed the fallback: only the one failed dispatch ran, no prior-question retry.
    expect(dispatchQueryTool.mock.calls.length).toBe(1);
    expect(result.data.declined).toBe(true);
    // And no raw bus error text leaks into the answer.
    expect(JSON.stringify(result.data)).not.toContain("RUNTIME_ERROR_INVALID_TOOL_INPUT");
  });

  it("the fallback does NOT fire on a resume turn whose question has NO referential cue (precision guard)", async () => {
    // Pins the hasReferentialCue leg with an incidental-"it" fresh question ("how much does it cost to
    // ship"): a self-contained question that merely follows earlier chat must NOT pull the prior turn's
    // mismatched evidence. "it" is deliberately NOT a cue (it peppers fresh questions), so the fallback is
    // suppressed and the turn keeps its deterministic no-grounding decline (a mutation dropping the cue gate
    // OR re-adding bare "it" to the cue set would fire a second dispatch over the prior invoices and fail this).
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    let m = 0;
    const result = await routeAndAnswer(CTX, "how much does it cost to ship", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "weather" } }] } : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [{ question: "how many invoices are overdue", answer: "You have 5 overdue invoices." }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // No referential cue: the in-loop empty semantic_search is the ONLY dispatch, no prior-question retry.
    expect(dispatchQueryTool.mock.calls.length).toBe(1);
    expect(result.data.declined).toBe(true);
  });

  it("terminal fallback ALSO fires when the decider ANSWERS immediately (never retrieves) on a resume turn", async () => {
    // The model variance the eval caught: on a resume turn the decider can answer straight from the prior
    // turn (action=answer at step 0) WITHOUT ever dispatching a retrieval, so an in-loop "empty
    // semantic_search" fallback would never engage and the turn declines with zero grounding. The TERMINAL
    // fallback covers this: the loop ends with zero evidence on a resume turn, so it retrieves ONCE keyed
    // on the prior question. dispatchQueryTool fires exactly once (the fallback), and the turn grounds.
    dispatchQueryTool.mockImplementation(async (...a: unknown[]) => {
      const args = a[2] as { query?: string };
      if ((args?.query ?? "").includes("how many meetings")) return { ok: true, data: { citations: [{ id: "c1", statement: "Product Review: Q3 roadmap" }], declined: false } };
      return { ok: true, data: { citations: [], declined: false } };
    });
    const result = await routeAndAnswer(CTX, "what are their titles?", {
      deps: {
        dispatchLLM: async (input) => {
          // The decider ALWAYS answers immediately (never call_tool): the pathological resume-variance case.
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "Product Review: Q3 roadmap [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      priorTurns: [{ question: "how many meetings do I have over the next two weeks", answer: "You have 3 meetings." }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The decider never retrieved, so the ONLY dispatch is the terminal fallback's prior-question retry.
    expect(dispatchQueryTool.mock.calls.length).toBe(1);
    expect((dispatchQueryTool.mock.calls[0]![2] as { query?: string }).query).toContain("how many meetings");
    expect(result.data.declined).toBe(false);
  });

  it("CON-58: a fresh VALUE question the decider routed to query_facts (no structured fact) is rescued by a terminal recall", async () => {
    // The Finance blessed-demo failure, reproduced from the live gateway trajectory: the decider routes
    // "current MRR / deals closing" to query_facts (a structured value/fact lookup) which finds NO structured
    // fact (zero citations), then answers, so the loop ends with zero grounding even though the answer IS in
    // unstructured passages retrievable by semantic_search. Because the only tool used was a structured
    // value-query tool, the terminal CON-58 fallback does ONE recall keyed on the CURRENT question, which
    // grounds. Single-shot, connected workspace, no named-provider gap -> the fallback fires and grounds.
    dispatchQueryTool.mockImplementation(async (...a: unknown[]) => {
      const tool = a[1] as string;
      if (tool === "semantic_search") return { ok: true, data: { citations: [{ id: "c1", statement: "Acme deal closing this quarter, $40k MRR" }], declined: false } };
      return { ok: true, data: { citations: [], declined: false } }; // query_facts: no structured fact -> no citations
    });
    let m = 0;
    const result = await routeAndAnswer(CTX, "What is our current MRR and which deals are closing this quarter?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            // step 0 routes to query_facts (the live gateway mis-route); step 1 answers over the (empty) evidence.
            const decision = m === 1 ? { intent: "trivial", steps: [{ tool: "query_facts", args: { factKey: "mrr" } }] } : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "Acme deal is closing this quarter at $40k MRR [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
      // single-shot: NO priorTurns (MCP `ask` / POST /query), so this is not a referential resume.
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Two dispatches: the mis-routed query_facts, then the terminal CON-58 recall keyed on the question.
    expect(dispatchQueryTool.mock.calls.length).toBe(2);
    expect(dispatchQueryTool.mock.calls[1]![1]).toBe("semantic_search");
    expect((dispatchQueryTool.mock.calls[1]![2] as { query?: string }).query).toContain("MRR");
    // The fallback grounded, so the turn is a real answer, NOT a no-grounding decline.
    expect(result.data.declined).toBe(false);
  });

  it("CON-58: the terminal recall is SUPPRESSED when the decider DID search in-loop (a fresh search that grounds nothing keeps its decline)", async () => {
    // Pins the dispatchedAuthoritativeEmptyTool leg for semantic_search: a fresh question whose in-loop
    // semantic_search legitimately grounds nothing must NOT trigger a second redundant recall (that would
    // re-run the search the decider already ran). Exactly one dispatch, and the turn keeps its decline.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    let m = 0;
    const result = await routeAndAnswer(CTX, "what is our headcount by department", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "headcount by department" } }] } : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(dispatchQueryTool.mock.calls.length).toBe(1); // in-loop search already ran; no terminal recall
    expect(result.data.declined).toBe(true);
  });

  it("CON-189: an empty lookup_policy / get_entity (a temperature-unpinnable claude -p misroute) falls through to the terminal recall", async () => {
    // CON-189: on the self-host R3 posture `claude -p` cannot be pinned to temperature=0, so the CON-97
    // deterministic-planning guarantee breaks and the planner routes the SAME content-recall question to
    // lookup_policy / get_entity ~2/3 of runs. Their empty result is then a ROUTING ARTIFACT, not a
    // deliberate decline, so it must fall through to ONE deterministic semantic_search recall before
    // declining (CON-100 soft-redirect / CON-103 best-effort posture). lookup_policy + get_entity are in
    // RESCUE_ELIGIBLE_EMPTY_TOOLS, so dispatchedAuthoritativeEmptyTool stays false and the recall fires.
    dispatchQueryTool.mockImplementation(async (...a: unknown[]) => {
      const tool = a[1] as string;
      if (tool === "semantic_search") return { ok: true, data: { citations: [{ id: "c1", statement: "The Connect-Paperclip card walks through a cold-start ingest" }], declined: false } };
      return { ok: true, data: { citations: [], declined: false } }; // lookup_policy: no confirmed policy -> empty
    });
    let m = 0;
    const result = await routeAndAnswer(CTX, "What is our policy on cryptocurrency payments?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            const decision = m === 1 ? { intent: "trivial", steps: [{ tool: "lookup_policy", args: { topic: "cryptocurrency" } }] } : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          // Compose grounds in the recalled candidate (cites [c1] so the faithfulness gate passes).
          return { ok: true, data: { finalText: "Connecting Paperclip runs a cold-start ingest via the console card [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Two dispatches: the mis-routed lookup_policy, then the terminal CON-189 recall keyed on the question.
    expect(dispatchQueryTool.mock.calls.length).toBe(2);
    expect(dispatchQueryTool.mock.calls[0]![1]).toBe("lookup_policy");
    expect(dispatchQueryTool.mock.calls[1]![1]).toBe("semantic_search");
    // The recall grounded, so the turn is a real answer, NOT a hard structured decline.
    expect(result.data.declined).toBe(false);
  });

  it("CON-58/CON-189: the terminal recall STILL does NOT override an authoritative temporal-tool decline (whats_changed)", async () => {
    // Regression guard: the rescue is reserved for the rescue-eligible empties (structured_query / query_facts
    // / get_entity / lookup_policy). A temporal tool (whats_changed / as_of / find_stale) whose empty result is
    // a LEGITIMATE answer ("nothing changed") is NOT rescue-eligible, so dispatchedAuthoritativeEmptyTool is
    // set and the recall stays out of the way -- even though a topical semantic_search WOULD surface a
    // loosely-related passage. This keeps the honest "nothing changed" decline for genuine temporal questions.
    dispatchQueryTool.mockImplementation(async (...a: unknown[]) => {
      const tool = a[1] as string;
      if (tool === "semantic_search") return { ok: true, data: { citations: [{ id: "c1", statement: "A Jira issue mentions beta release work" }], declined: false } };
      return { ok: true, data: { citations: [], declined: false } }; // whats_changed: nothing changed -> empty
    });
    let m = 0;
    const result = await routeAndAnswer(CTX, "what changed in the last week", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            const decision = m === 1 ? { intent: "trivial", steps: [{ tool: "whats_changed", args: {} }] } : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Only the whats_changed dispatch ran; NO terminal recall despite candidates being available.
    expect(dispatchQueryTool.mock.calls.length).toBe(1);
    expect(dispatchQueryTool.mock.calls[0]![1]).toBe("whats_changed");
    expect(result.data.declined).toBe(true);
  });

  it("CON-58: the terminal recall does NOT fire when the question names an UNCONNECTED provider (capability-gap preserved)", async () => {
    // Pins the !namedProviderGapKind leg: only GMAIL is connected, and the question names Stripe (whose
    // kinds are all absent). Even though the decider never searched, the fallback must stay out of the way
    // so the deterministic capability-gap answer ("Stripe isn't connected") owns the turn. No tool dispatch.
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const result = await routeAndAnswer(CTX, "what is our Stripe MRR", {
      deps: {
        dispatchLLM: async (input) => {
          // The decider answers immediately (never retrieves); the up-front named-provider gap should win.
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(dispatchQueryTool).not.toHaveBeenCalled(); // no terminal recall when a named-provider gap applies
    expect(result.data.declined).toBe(true);
  });

  it("a budget-denied DECIDER dispatch stops the loop gracefully (no tool dispatched, a clean decline)", async () => {
    // Simulates the workspace budget gate (checkWorkspaceBudget) denying the very first decider call.
    // agentStep maps a failed dispatch to {action:'answer'}, so the loop stops; the terminal compose is
    // ALSO denied, so routeAndAnswer returns a clean no-grounding decline, never a crash or a spend.
    const deps: RouterDeps = {
      dispatchLLM: async () => ({ ok: false, error: { code: "BUDGET_EXCEEDED", message: "workspace token budget exhausted" } }),
    };
    const result = await routeAndAnswer(CTX, "anything", { deps });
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
    const result = await routeAndAnswer(CTX, "two-step but budget dies", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Bounded: at most the one step-0 tool dispatch ran; the result is a clean decline (compose denied).
    expect(dispatchQueryTool.mock.calls.length).toBeLessThanOrEqual(1);
    expect(result.data.declined).toBe(true);
    expect(JSON.stringify(result.data)).not.toContain("BUDGET_EXCEEDED");
  });
});

describe("CON-45: the product ALWAYS loops (oneshot pipeline + QUERY_LOOP_MODE removed)", () => {
  // CON-45 removed the oneshot classify-then-execute pipeline AND the env-driven kill-switch entirely:
  // there is no option, env var, or product entrypoint that can select anything but the bounded agent
  // loop. These tests pin that invariant by inspecting which routing SYSTEM prompt the dispatch sees:
  // the loop's decider system carries the "LOOP MODE" marker, and there is no longer any classifier-only
  // ("query ROUTER" WITHOUT "LOOP MODE") oneshot dispatch.
  function captureSystems(): { systems: string[]; deps: RouterDeps } {
    const systems: string[] = [];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: "grounded" }], declined: false } });
    return {
      systems,
      deps: {
        dispatchLLM: async (input) => {
          systems.push(input.system);
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          if (input.system.includes("query ROUTER")) {
            return { ok: true, data: { finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "composed [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    };
  }

  it("no loopMode opt routes through the LOOP (the only product strategy)", async () => {
    const cap = captureSystems();
    const result = await routeAndAnswer(CTX, "anything", { deps: cap.deps }); // no loopMode opt
    expect(result.ok).toBe(true);
    // The decider ran the LOOP MODE system. The oneshot path never emits LOOP MODE, so its presence is
    // the proof the loop ran; the regression guard below pins that no env var can flip this.
    expect(cap.systems.some((s) => s.includes("LOOP MODE"))).toBe(true);
  });

  it("CON-40a regression: QUERY_LOOP_MODE=oneshot in the env is IGNORED — the product still loops", async () => {
    // The kill-switch is gone: routeAndAnswer no longer reads QUERY_LOOP_MODE, so even with the legacy
    // env set to oneshot a product call (no opts.loopMode) routes through the LOOP. This pins that the
    // env can never resurrect the oneshot path in the product.
    process.env["QUERY_LOOP_MODE"] = "oneshot";
    const cap = captureSystems();
    const result = await routeAndAnswer(CTX, "anything", { deps: cap.deps }); // no loopMode opt -> env must NOT decide
    expect(result.ok).toBe(true);
    // LOOP MODE present is the proof the loop ran: the oneshot path NEVER emits the LOOP MODE decider
    // system (see the oneshot test below, which pins its absence). If the env still selected oneshot,
    // LOOP MODE would be absent.
    expect(cap.systems.some((s) => s.includes("LOOP MODE"))).toBe(true);
  });

  it("CON-45: oneshot is GONE — every routing dispatch is the LOOP MODE decider, never a classifier-only call", async () => {
    // The oneshot pipeline emitted a classifier-only routing system ("query ROUTER" WITHOUT "LOOP MODE").
    // After the rip-out the ONLY routing dispatch the router ever makes is the loop's decider, whose
    // system carries the "LOOP MODE" marker. So no dispatched ROUTING system may be a classifier-only
    // call: every system that mentions "query ROUTER" must also carry "LOOP MODE" (the compose system
    // mentions neither). This is the structural proof the single-plan oneshot path no longer exists.
    const cap = captureSystems();
    const result = await routeAndAnswer(CTX, "anything", { deps: cap.deps });
    expect(result.ok).toBe(true);
    const routingSystems = cap.systems.filter((s) => s.includes("query ROUTER"));
    expect(routingSystems.length).toBeGreaterThan(0);
    expect(routingSystems.every((s) => s.includes("LOOP MODE"))).toBe(true);
  });
});

describe("hasReferentialCue: the terminal-fallback precision guard", () => {
  // The guard the terminal resume-fallback uses to tell a referential FOLLOW-UP (fire) from a fresh,
  // self-contained question that merely follows earlier chat (skip, keep the deterministic decline).
  it("fires for anaphoric pronouns and listing-continuations (genuine follow-ups), one per cue family", () => {
    for (const q of [
      "What are their titles and times?", // possessive pronoun
      "What are they worth in dollars?", // subject pronoun
      "are theirs included too?", // theirs
      "summarize them for me", // them
      "who are these again?", // demonstrative these
      "show me those", // demonstrative those
      "are the ones from Acme included?", // the ones
      "what is the rest of the list?", // the rest
      "is the latter still open?", // the latter
      "list them by date", // list-them continuation
      "which ones are overdue?", // which ones
      "what about last week?", // deictic time (week)
      "summarize last month", // deictic time (month)
      "recap last quarter", // deictic time (quarter)
    ]) {
      expect(hasReferentialCue(q), q).toBe(true);
    }
  });

  it("does NOT fire for fresh, self-contained questions (the deliberate under-fire bias)", () => {
    for (const q of [
      "what is the weather today",
      "how many invoices are overdue",
      "what meetings do I have over the next two weeks",
      "what is the revenue this year", // weak deictic "this" deliberately excluded
      "list my contacts", // "list" without them/these/those
      "who emails me most",
      // The highest-frequency weak tokens are deliberately EXCLUDED so they do not over-fire on fresh turns:
      "is it raining", // bare "it"
      "how much does it cost to ship", // bare "it"
      "what time is it", // bare "it"
      "what is its capital", // bare "its"
      "what about pricing", // bare "what about" (a fresh topic pivot, not an anaphor)
    ]) {
      expect(hasReferentialCue(q), q).toBe(false);
    }
  });
});
