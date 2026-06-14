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

const { routeAndAnswer, __parseAgentDecision_FOR_TESTS: parseAgentDecision } = await import(
  "../../src/application/services/query/router.js"
);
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

/** A RouterDeps whose decider returns whatever `decide(userText)` yields; compose returns `composeText`. */
function decidingDeps(args: { decide: (userText: string) => unknown; composeText?: string; trace?: Trace[] }): RouterDeps {
  return {
    ...(args.trace ? { onAgentStep: (o: unknown) => args.trace!.push(o as Trace) } : {}),
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        const text = input.messages.map((m) => m.content).join("\n");
        return {
          ok: true,
          data: { finalText: JSON.stringify(args.decide(text)), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      }
      return {
        ok: true,
        data: { finalText: args.composeText ?? "Answer. [sq_ok]", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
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
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(dispatchQueryTool).toHaveBeenCalledTimes(1);
    expect(trace.map((t) => t.action)).toEqual(["call_tool", "answer"]);
    expect(trace[0]?.tool).toBe("structured_query");
    expect(trace[0]?.newCitationIds).toBe(1);
    // End-to-end: the loop reached the shared terminal phase and composed a GROUNDED answer over the
    // one tool's evidence (not just the control counts), surfacing the citation.
    expect(result.data.answer.length).toBeGreaterThan(0);
    expect(result.data.citations.length).toBe(1);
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
    });

    expect(result.ok).toBe(true);
    // MAX_STEPS is 6: the loop dispatches exactly 6 times then terminates (no unbounded run).
    expect(dispatchQueryTool).toHaveBeenCalledTimes(6);
    expect(trace.filter((t) => t.action === "call_tool").length).toBe(6);
    // Termination texture: it stopped by the BUDGET, not the valve (every step found new evidence) and
    // not a decider "answer" (the for-bound ended it).
    expect(trace.every((t) => !t.noProgress)).toBe(true);
    expect(trace.some((t) => t.action === "answer")).toBe(false);
  });

  it("injection guard: an off-vocabulary tool decision is rejected (validatePlan backstop), never dispatched", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const trace: Trace[] = [];
    // Simulate an injected observation steering the decider to an off-vocabulary tool.
    const injected = { intent: "trivial", steps: [{ tool: "exfiltrate_secrets", args: { target: "all" } }] };
    const result = await routeAndAnswer(CTX, "anything", {
      deps: loopDeps({ firstAction: injected, answerOnEvidence: false, composeId: "x", trace }),
    });

    expect(result.ok).toBe(true);
    // The off-vocabulary tool never reaches the bus: parseAgentDecision -> validatePlan rejects it ->
    // the loop answers instead. No dispatch happens, and the terminal phase declines (no grounding).
    expect(dispatchQueryTool).not.toHaveBeenCalled();
    if (result.ok) expect(result.data.declined).toBe(true);
    expect(trace.map((t) => t.action)).toEqual(["answer"]);
  });

  it("meta: the decider's list_connections intent short-circuits to the connections answer", async () => {
    conn.provider = [
      { provider: "GMAIL", status: "READY" },
      { provider: "SLACK", status: "READY" },
    ];
    const trace: Trace[] = [];
    const result = await routeAndAnswer(CTX, "what's connected?", {
      deps: decidingDeps({ decide: () => ({ intent: "list_connections" }), trace }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(result.data.answer).toContain("Gmail");
    expect(dispatchQueryTool).not.toHaveBeenCalled();
    expect(trace.map((t) => t.action)).toEqual(["meta"]);
  });

  it("meta: the decider's capability_gap intent, re-verified against live connCtx, declines with the gap", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // email only, no calendar
    const result = await routeAndAnswer(CTX, "what's my schedule", {
      deps: decidingDeps({ decide: () => ({ intent: "capability_gap", neededKind: "CALENDAR_EVENT" }) }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("/connections");
    expect(dispatchQueryTool).not.toHaveBeenCalled();
  });

  it("CON-100: a call_tool structured_query for an UNAVAILABLE kind soft-redirects to recall, then surfaces the gap when recall grounds nothing", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // no calendar connected
    // The redirected semantic_search grounds nothing (no calendar data on a Gmail-only workspace).
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const calPlan = {
      intent: "trivial",
      steps: [
        {
          tool: "structured_query",
          args: { source: "episodes", filters: [{ field: "kind", op: "eq", value: "CALENDAR_EVENT" }], aggregate: { fn: "count" } },
        },
      ],
    };
    const result = await routeAndAnswer(CTX, "how many meetings", {
      deps: decidingDeps({ decide: () => calPlan }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    // GENUINE gap (nothing grounds anywhere): the captured kind is surfaced as the capability-gap.
    expect(result.data.reason).toBe("capability-gap");
    // CON-100: the gap is now a SOFT redirect, so the recall WAS attempted (the structured_query as
    // emitted was never dispatched) before falling back to the honest capability-gap message.
    expect(dispatchQueryTool).toHaveBeenCalled();
  });

  it("a dispatch error mid-loop terminates cleanly and declines with the generic texture (no raw error leak)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: false,
      error: { code: "RUNTIME_ERROR_INVALID_TOOL_INPUT", message: '[{"path":["args"],"message":"secret zod detail"}]' },
    });
    const result = await routeAndAnswer(CTX, "how many emails do I have", {
      deps: decidingDeps({ decide: () => COUNT_PLAN }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(dispatchQueryTool).toHaveBeenCalledTimes(1); // one dispatch, then break (no unbounded retry)
    expect(result.data.declined).toBe(true);
    // Neither the raw zod / internal error text NOR the error code reaches the user-facing answer;
    // only the generic decline texture is surfaced (load-bearing: assert the generic text is present).
    expect(result.data.answer).not.toContain("secret zod detail");
    expect(result.data.answer).not.toContain("RUNTIME_ERROR_INVALID_TOOL_INPUT");
    expect(result.data.answer).toContain("could not ground");
  });

  it("S3 self-correction: a compile failure feeds the typed cause to the next decision, which grounds", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let dispatchN = 0;
    dispatchQueryTool.mockImplementation(async () => {
      dispatchN += 1;
      if (dispatchN === 1) {
        // A self-correctable compile failure: no citations, a typed retry cause.
        return { ok: true, data: { citations: [], declined: false, retryFeedback: "orderBy key not in the allowlist" } };
      }
      return { ok: true, data: { citations: [{ id: "sq_ok", statement: "count: 5" }], declined: false } };
    });
    let sawFeedbackInDecider = false;
    const result = await routeAndAnswer(CTX, "how many emails do I have", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            const text = input.messages.map((m) => m.content).join("\n");
            if (text.includes("FAILED for this reason")) sawFeedbackInDecider = true;
            return {
              ok: true,
              data: { finalText: JSON.stringify(COUNT_PLAN), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
            };
          }
          return {
            ok: true,
            data: { finalText: "There are 5. [sq_ok]", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
          };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The typed compile cause was fed to the NEXT decider (loop-mode S3 parity with oneshot).
    expect(sawFeedbackInDecider).toBe(true);
    expect(result.data.declined).toBe(false);
    expect(result.data.citations.length).toBe(1); // the corrected call grounded
  });

  it("S3 self-correction works on a LATER step too: a compile fail AFTER grounding still threads the cause", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let dispatchN = 0;
    dispatchQueryTool.mockImplementation(async () => {
      dispatchN += 1;
      if (dispatchN === 1) return { ok: true, data: { citations: [{ id: "a", statement: "first" }], declined: false } };
      if (dispatchN === 2) return { ok: true, data: { citations: [], declined: false, retryFeedback: "bad orderBy key" } };
      return { ok: true, data: { citations: [{ id: "b", statement: "second" }], declined: false } };
    });
    let feedbackSeenAfterGrounding = false;
    const result = await routeAndAnswer(CTX, "compound", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            const text = input.messages.map((m) => m.content).join("\n");
            // The cause must arrive AFTER step 0 already grounded "[a]" (proving the valve did not eat it).
            if (text.includes("FAILED for this reason") && text.includes("[a]")) feedbackSeenAfterGrounding = true;
            return { ok: true, data: { finalText: JSON.stringify(COUNT_PLAN), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "ok [a] [b]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The no-progress valve does NOT swallow a compile failure: step 1's retryFeedback (zero new
    // citations) still threaded to step 2, which self-corrected and grounded.
    expect(feedbackSeenAfterGrounding).toBe(true);
    expect(result.data.declined).toBe(false);
  });

  it("partial-overlap: a re-fetch returning a SEEN + a NEW citation does not duplicate the seen evidence", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let dispatchN = 0;
    dispatchQueryTool.mockImplementation(async () => {
      dispatchN += 1;
      if (dispatchN === 1) {
        return { ok: true, data: { citations: [{ id: "a", statement: "alpha" }, { id: "b", statement: "bravo" }], declined: false } };
      }
      // overlapping re-fetch: b is already seen, c is new.
      return { ok: true, data: { citations: [{ id: "b", statement: "bravo" }, { id: "c", statement: "charlie" }], declined: false } };
    });
    let composeEvidence = "";
    const result = await routeAndAnswer(CTX, "list things", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            const text = input.messages.map((m) => m.content).join("\n");
            const decision = text.includes("[c]")
              ? { intent: "answer" }
              : { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "things" } }] };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          composeEvidence = input.messages.map((m) => m.content).join("\n");
          return { ok: true, data: { finalText: "a, b, c [a] [b] [c]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    // The seen citation "b" appears EXACTLY once in the compose evidence (the re-fetch did not duplicate it).
    expect((composeEvidence.match(/\[b\]/g) ?? []).length).toBe(1);
    if (result.ok) expect(result.data.declined).toBe(false);
  });

  it("a mid-trajectory capability-gap does NOT discard already-grounded evidence", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // email yes, calendar no
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "e1", statement: "an email" }], declined: false } });
    const emailPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "emails" } }] };
    const calPlan = {
      intent: "trivial",
      steps: [{ tool: "structured_query", args: { source: "episodes", filters: [{ field: "kind", op: "eq", value: "CALENDAR_EVENT" }], aggregate: { fn: "count" } } }],
    };
    let n = 0;
    const result = await routeAndAnswer(CTX, "summarize my emails and my meetings", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            n += 1;
            // step 0: email (grounds e1). step 1: the calendar half (hits the unavailable-kind gap).
            const decision = n === 1 ? emailPlan : calPlan;
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "Your emails: ... [e1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The calendar gap on step 1 must NOT throw away the email grounding from step 0: it composes the
    // emails instead of returning a pure "nothing connected" capability-gap decline.
    expect(result.data.declined).toBe(false);
    expect(result.data.citations.length).toBe(1); // the calendar recall re-surfaced e1 (already seen) -> no net-new
    // CON-100: the calendar half now SOFT-redirects to a recall (semantic_search) rather than gapping
    // pre-dispatch, so the tool is dispatched twice (email step + redirected calendar step). The prior
    // grounding is still preserved (citations stays at 1) and the answer still composes the emails.
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2);
  });

  it("a bogus capability_gap (the decider names an AVAILABLE kind) does not produce a capability-gap decline", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // EMAIL_THREAD IS available
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const result = await routeAndAnswer(CTX, "how many emails", {
      deps: decidingDeps({ decide: () => ({ intent: "capability_gap", neededKind: "EMAIL_THREAD" }) }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The kind IS available, so capabilityGapKind returns null; the loop breaks and the terminal phase
    // declines as no-grounding (0 citations), NEVER a false capability-gap.
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("no-grounding");
  });

  it("two structured_query aggregates sharing a positional id are BOTH grounded (no false dedup)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let n = 0;
    dispatchQueryTool.mockImplementation(async () => {
      n += 1;
      // Both calls return the CONSTANT positional id "sq_agg" but DIFFERENT statements (the real
      // structured_query behavior). id-only dedup would drop the second; content-keyed dedup keeps it.
      if (n === 1) return { ok: true, data: { citations: [{ id: "sq_agg", statement: "emails count: 12" }], declined: false } };
      return { ok: true, data: { citations: [{ id: "sq_agg", statement: "meetings count: 5" }], declined: false } };
    });
    let composeEvidence = "";
    let m = 0;
    const result = await routeAndAnswer(CTX, "how many emails and meetings", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            const decision = m <= 2 ? COUNT_PLAN : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          composeEvidence = input.messages.map((mm) => mm.content).join("\n");
          return { ok: true, data: { finalText: "12 and 5 [sq_agg]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The SECOND aggregate (meetings count: 5) must NOT be dropped as a false duplicate of the first.
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2);
    expect(composeEvidence).toContain("emails count: 12");
    expect(composeEvidence).toContain("meetings count: 5");
    expect(result.data.declined).toBe(false);
    // The valve (content-keyed) did NOT drop the second aggregate: BOTH counts reach the compose
    // evidence (asserted above), so the answer text carries both. The terminal citation list then
    // collapses the two shared-positional-id rows to ONE (the documented bare-id limitation;
    // content-unique facet ids that would surface both are deferred to S2).
    expect(result.data.citations.length).toBe(1);
  });

  it("a mid-loop decider inference failure stops cleanly and composes over what already grounded", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "g1", statement: "grounded" }], declined: false } });
    let deciderCall = 0;
    const result = await routeAndAnswer(CTX, "a question", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            deciderCall += 1;
            // step 0 grounds; step 1's decider inference FAILS -> agentStep returns answer -> loop stops.
            if (deciderCall === 1) {
              return { ok: true, data: { finalText: JSON.stringify(COUNT_PLAN), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
            }
            return { ok: false, error: { code: "INFERENCE_TIMEOUT", message: "boom" } };
          }
          return { ok: true, data: { finalText: "answer [g1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A transient decider failure mid-loop stops (no throw, no unbounded retry) and composes the
    // step-0 grounding rather than discarding it.
    expect(result.data.declined).toBe(false);
    expect(result.data.citations.length).toBe(1);
  });
});

describe("parseAgentDecision contract (decider output -> typed action)", () => {
  it("maps each decider intent to an action and rejects an off-vocabulary tool", () => {
    expect(parseAgentDecision({ intent: "answer" })).toEqual({ action: "answer" });
    expect(parseAgentDecision({ intent: "list_connections" })).toEqual({ action: "meta", intent: "list_connections" });
    expect(parseAgentDecision({ intent: "capability_gap", neededKind: "CALENDAR_EVENT" })).toEqual({
      action: "meta",
      intent: "capability_gap",
      neededKind: "CALENDAR_EVENT",
    });
    expect(
      parseAgentDecision({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] }),
    ).toEqual({ action: "call_tool", tool: "semantic_search", args: { query: "x" } });
    // An off-vocabulary tool (an injected observation steering the decider) is rejected -> null,
    // so the loop answers instead of dispatching it (the validatePlan backstop).
    expect(parseAgentDecision({ intent: "trivial", steps: [{ tool: "exfiltrate", args: {} }] })).toBeNull();
    expect(parseAgentDecision("not an object")).toBeNull();
  });
});
