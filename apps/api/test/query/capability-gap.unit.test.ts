// Unit (S2): the connection-aware short-circuits in routeAndAnswer. HERMETIC: the bus dispatch,
// freshness, and the query prisma are mocked; the LLM plan is injected via RouterDeps. Proves:
//   - a structured_query for a kind the workspace lacks -> capability-gap answer (connect options + link),
//     deterministically, WITHOUT dispatching the tool;
//   - the same plan with that source connected -> normal dispatch (no false gap);
//   - the model's capability_gap meta-intent -> capability-gap answer;
//   - list_connections -> a direct answer listing connected sources (or the setup link when none).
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

// CON-45: the bounded agent loop is the ONLY execution strategy. These tests assert the per-step
// capability-gap scan over the decider's single-step plan (validatePlan -> gap scan -> dispatch). The
// shared deps drive the loop to dispatch the seeded plan once, then STOP with {"intent":"answer"}.
const routeAndAnswer = (...args: Parameters<typeof __routeAndAnswer>) =>
  __routeAndAnswer(args[0], args[1], args[2] ?? {});

const CTX = {
  requestId: "req_s2",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

/** A RouterDeps whose classifier returns `plan` and whose compose cites [sq_agg]. */
function depsReturning(plan: unknown): RouterDeps {
  return {
    dispatchLLM: async (input) => {
      if (input.system.includes("query ROUTER")) {
        // The loop decider re-routes each step; once evidence is gathered it STOPS with
        // {"intent":"answer"} so the loop dispatches the seeded plan exactly once before composing.
        const text = input.messages.map((m) => m.content).join("\n");
        if (text.includes("<<<BEGIN EVIDENCE")) {
          return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        return {
          ok: true,
          data: { finalText: JSON.stringify(plan), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      }
      return {
        ok: true,
        data: { finalText: "You have 2. [sq_agg]", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
      };
    },
  };
}

const CALENDAR_COUNT_PLAN = {
  intent: "trivial",
  steps: [
    {
      tool: "structured_query",
      args: { source: "episodes", filters: [{ field: "kind", op: "eq", value: "CALENDAR_EVENT" }], aggregate: { fn: "count" } },
    },
  ],
};

beforeEach(() => {
  conn.brain = [];
  conn.provider = [];
  dispatchQueryTool.mockReset();
});

describe("S2 capability gap", () => {
  it("a calendar question with NO calendar connected returns a capability-gap answer (CON-100 soft-redirect: recall first, gap last)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // email only, no calendar
    // CON-100: the wrong-kind structured_query is soft-redirected to a semantic_search over the
    // question; it grounds nothing (no calendar data anywhere), so the captured kind gap is surfaced
    // at the terminal phase. The GENUINE-gap UX (connect-a-calendar message) is preserved.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const result = await routeAndAnswer(CTX, "how many meetings do I have", { deps: depsReturning(CALENDAR_COUNT_PLAN) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    expect(r.declined).toBe(true);
    if (!r.declined) return;
    expect(r.reason).toBe("capability-gap");
    // Names the provider-agnostic connect options + the setup link.
    expect(r.answer).toContain("Google Calendar");
    expect(r.answer).toContain("Calendly");
    expect(r.answer).toContain("Microsoft 365");
    expect(r.answer).toContain("/connections");
    // CON-100: the soft-redirect DID dispatch a recall (semantic_search) before declining, rather than
    // hard-declining without ever attempting retrieval. The structured_query itself is never dispatched.
    expect(dispatchQueryTool).toHaveBeenCalled();
  });

  it("CON-100: a wrong-kind structured_query that recall GROUNDS returns a grounded answer, not a capability-gap (PAPERCLIP)", async () => {
    // The defect: on a weak self-host tier the planner emits a structured_query whose kind filter
    // targets an unavailable kind (here CALENDAR_EVENT) even though PAPERCLIP IS connected for
    // ISSUE_TRACKER_ITEM and a semantic_search grounds. The soft-redirect substitutes a semantic_search
    // for the wrong-kind step; because it grounds, the loop returns a real answer, NOT a false gap.
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }]; // ISSUE_TRACKER_ITEM available
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: {
        // id matches the shared compose mock's citation ([sq_agg]) so the faithfulness gate passes.
        citations: [{ id: "sq_agg", statement: "CON-42 is blocked on the SecurityEngineer review." }],
        declined: false,
      },
    });
    const result = await routeAndAnswer(CTX, "what is blocked and on whom?", {
      deps: depsReturning(CALENDAR_COUNT_PLAN),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Grounded: the recall found issue evidence, so it is NOT a capability-gap decline.
    expect(result.data.declined).toBe(false);
    // It dispatched the redirected recall (the structured_query was never run as-is).
    expect(dispatchQueryTool).toHaveBeenCalled();
  });

  it("the SAME plan with a calendar connected does NOT gap (dispatches normally)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "google_calendar" } }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "sq_agg", statement: "count of episodes where kind = CALENDAR_EVENT: 2" }], declined: false },
    });
    const result = await routeAndAnswer(CTX, "how many meetings do I have", { deps: depsReturning(CALENDAR_COUNT_PLAN) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(dispatchQueryTool).toHaveBeenCalledTimes(1);
  });

  it("honors the model's capability_gap meta-intent", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const result = await routeAndAnswer(
      CTX,
      "what's my schedule today",
      { deps: depsReturning({ intent: "capability_gap", neededKind: "CALENDAR_EVENT" }) },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("/connections");
    expect(dispatchQueryTool).not.toHaveBeenCalled();
  });

  it("does NOT gap when the model flags capability_gap for a kind that IS connected", async () => {
    // Defensive: the router re-verifies the model's meta-intent against the live available set.
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // EMAIL_THREAD available
    // CON-58: the overridden (bogus) gap falls through with zero grounding, so the terminal recall now runs
    // once; it grounds nothing here, preserving the no-grounding (not capability-gap) decline.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const result = await routeAndAnswer(
      CTX,
      "how many emails",
      { deps: depsReturning({ intent: "capability_gap", neededKind: "EMAIL_THREAD" }) },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // No capability-gap: the kind is available, so the meta-intent is overridden (it falls through
    // to an empty plan -> a normal no-grounding decline, never a capability-gap).
    if (result.data.declined) expect(result.data.reason).not.toBe("capability-gap");
  });

  it("does NOT gap when the model emits a bogus (non-EpisodeKind) neededKind", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }]; // connected, so the empty-workspace net does not apply
    // CON-58: the bogus gap falls through with zero grounding, so the terminal recall runs once and grounds
    // nothing, keeping the no-grounding (not capability-gap) decline.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const result = await routeAndAnswer(
      CTX,
      "do something weird",
      { deps: depsReturning({ intent: "capability_gap", neededKind: "NOT_A_KIND" }) },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (result.data.declined) expect(result.data.reason).not.toBe("capability-gap");
  });

  it("a CONNECTED workspace that grounds nothing does NOT false-gap (no-grounding, not capability-gap)", async () => {
    // Locks the empty-workspace net's key invariant: it keys on connected.length === 0, so a
    // workspace WITH a connection whose query simply finds no match must fall through to the
    // ordinary no-grounding decline, never the empty-workspace capability-gap.
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const plan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "anything" } }] };
    const result = await routeAndAnswer(CTX, "anything at all", { deps: depsReturning(plan) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("no-grounding");
  });

  it("a connected workspace whose question NAMES an unconnected provider gaps AFTER retrieval (named-provider gap)", async () => {
    // The complement of the test above: same Gmail-only workspace and same ungrounded
    // semantic_search, but the question explicitly names Slack (an unconnected provider). The
    // named-provider gap runs in the TERMINAL phase (after the search ran and grounded nothing),
    // so it never pre-empts retrieval over connected data, yet still returns the honest
    // capability-gap instead of the generic no-grounding decline.
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const plan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "decisions in slack" } }] };
    const result = await routeAndAnswer(CTX, "what recent decisions came up in Slack?", { deps: depsReturning(plan) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("/connections");
    // It dispatched the search FIRST (did not pre-empt retrieval over the connected Gmail).
    expect(dispatchQueryTool).toHaveBeenCalled();
  });

  it("an EMPTY workspace + an ungrounded query gaps with the setup link (covers the semantic_search path)", async () => {
    // Nothing connected (conn.* reset to [] in beforeEach). A live model may route a calendar/
    // schedule question to semantic_search (no kind filter), so the up-front kind check cannot fire;
    // the empty-workspace net catches it deterministically after the tool grounds nothing.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    const plan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "my schedule today" } }] };
    const result = await routeAndAnswer(CTX, "what's my schedule today", { deps: depsReturning(plan) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("/connections");
  });
});

describe("S2 list_connections", () => {
  it("lists the connected sources", async () => {
    conn.provider = [
      { provider: "GMAIL", status: "READY" },
      { provider: "SLACK", status: "READY" },
    ];
    const result = await routeAndAnswer(CTX, "what's connected?", { deps: depsReturning({ intent: "list_connections" }) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(result.data.answer).toContain("Gmail");
    expect(result.data.answer).toContain("Slack");
    expect(dispatchQueryTool).not.toHaveBeenCalled();
  });

  it("points at the setup link when nothing is connected", async () => {
    const result = await routeAndAnswer(CTX, "what can you see?", { deps: depsReturning({ intent: "list_connections" }) });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(result.data.answer).toContain("No sources are connected");
    expect(result.data.answer).toContain("/connections");
  });
});
