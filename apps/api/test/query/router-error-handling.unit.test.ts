// Unit (M8-1): the query router never surfaces a dispatched-tool AppError as the
// answer text. A live model can emit a plan that PASSES vocabulary validation
// (a known tool name + an object args) but whose args FAIL the tool's schema at
// the bus (RUNTIME_ERROR_INVALID_TOOL_INPUT, e.g. find_stale with an off-enum
// staleKind). The router MUST drop that failed result and either re-plan once or
// cleanly decline with the typed texture, NEVER dumping the raw zod error array
// into the answer field (the live-run leak this milestone fixes).
//
// HERMETIC: the bus dispatch (tool-bus-binding), the freshness reader, and the
// query prisma getter are mocked so the test needs no DB / no network. The LLM
// dispatch is injected via RouterDeps. The deterministic faithfulness gate is
// exercised on the re-plan success path (a cited, grounded answer).
//
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi, beforeEach } from "vitest";

// --- Mock the bus dispatch seam so we can force an INVALID_TOOL_INPUT error or
// a grounded result without a DB. The router imports dispatchQueryTool from
// ./tool-bus-binding.js.
const dispatchQueryTool = vi.fn();
vi.mock("../../src/application/services/query/tool-bus-binding.js", () => ({
  dispatchQueryTool: (...a: unknown[]) => dispatchQueryTool(...a),
}));

// --- Mock the freshness reader (no DB). A minimal, READY, non-pending stamp.
vi.mock("../../src/application/services/query/freshness.js", () => ({
  loadFreshness: async () => ({
    perSource: [],
    asOfClock: new Date("2026-06-02T00:00:00Z"),
    coverage: { earliestCovered: null, backfilling: false },
    pending: true,
    label: "as of last sync (pending)",
  }),
}));

// --- Mock the prisma getter the router calls (the value is never used once
// loadFreshness is mocked, but the call must not throw).
vi.mock("../../src/application/services/query/tools/runtime-deps.js", () => ({
  getQueryPrisma: () => ({
    // S2: routeAndAnswer loads the connection context up front. These tests are about
    // dispatch-error handling on a workspace that HAS a connection (so the empty-workspace
    // capability-gap short-circuit does not pre-empt the dispatch-error decline paths).
    connection: { findMany: async () => [{ status: "READY", connectorType: { key: "gmail" } }] },
    providerConnection: { findMany: async () => [] },
  }),
}));

const { routeAndAnswer: __routeAndAnswer, __CLASSIFIER_SYSTEM_FOR_TESTS, __COMPOSE_SYSTEM_FOR_TESTS } =
  await import("../../src/application/services/query/router.js");
import type { RouterDeps } from "../../src/application/services/query/router.js";

// CON-45: the bounded agent loop is the ONLY execution strategy. These M8-1 error-leak tests assert
// the compose path's typed-decline texture under the loop's self-correction (a dispatch error feeds the
// typed cause back to the decider, which re-plans to a different tool).
const routeAndAnswer = (...args: Parameters<typeof __routeAndAnswer>) =>
  __routeAndAnswer(args[0], args[1], args[2] ?? {});
import { COLUMNS } from "../../src/application/services/query/tools/compile-structured-query.js";
import { EpisodeKind } from "@connectai/database";

const CTX = {
  requestId: "req_m8",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-02T00:00:00Z"),
} as const;

// The raw zod error string the bus's INVALID_TOOL_INPUT carries (the exact
// shape that leaked in the live run). The router must NEVER let this reach the
// answer.
const RAW_ZOD_ERROR =
  'find_stale: [{"code":"invalid_value","path":["staleKind"],' +
  '"message":"expected one of COLD_LEAD|OVERDUE|UNANSWERED"}]';

beforeEach(() => {
  dispatchQueryTool.mockReset();
});

// A loop decider that routes the security question to find_stale with an off-enum staleKind (the live
// misroute). validatePlan ACCEPTS this (find_stale is in the vocabulary, args is an object); the bus
// rejects it at schema validation. The loop feeds the typed dispatch cause back to the decider, which
// then re-plans to semantic_search (the corrected route). Once evidence is gathered the decider STOPS
// with {"intent":"answer"}, so the terminal compose grounds-or-declines over the accumulated evidence.
function classifyToInvalidFindStale(): RouterDeps["dispatchLLM"] {
  let routed = 0;
  return async (input) => {
    if (input.system.includes("LOOP MODE")) {
      const text = input.messages.map((m) => m.content).join("\n");
      if (text.includes("<<<BEGIN EVIDENCE")) {
        return { ok: true, data: { finalText: JSON.stringify({ intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      routed += 1;
      const plan =
        routed === 1
          ? { intent: "trivial", steps: [{ tool: "find_stale", args: { staleKind: "account_security" } }] }
          : { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "account security" } }] };
      return { ok: true, data: { finalText: JSON.stringify(plan), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    }
    // Compose leg: echo a grounded answer citing the first evidence id.
    const text = input.messages.map((m) => m.content).join("\n");
    const m = text.match(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]+)/);
    return {
      ok: true,
      data: {
        finalText: m ? `${m[2]} [${m[1]}]` : "INSUFFICIENT_EVIDENCE",
        finishReason: "end_turn",
        contractOk: true,
        contractRetries: 0,
      },
    };
  };
}

describe("query router error handling (M8-1)", () => {
  it("a HARD dispatch INVALID_TOOL_INPUT NEVER leaks the raw error; the loop breaks and cleanly declines", async () => {
    // CON-45: a hard dispatch error (ok:false) is terminal in the loop — it breaks and declines cleanly,
    // it does NOT re-plan to a fallback tool (the removed oneshot pipeline did). find_stale is dispatched
    // exactly once. The headline invariant is the leak safety: the raw zod array never reaches the answer.
    dispatchQueryTool.mockResolvedValueOnce({
      ok: false,
      error: { code: "INVALID_TOOL_INPUT", message: RAW_ZOD_ERROR, statusHint: 400 },
    });

    const deps: RouterDeps = { dispatchLLM: classifyToInvalidFindStale() };
    const result = await routeAndAnswer(CTX, "anything about account security?", { deps });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;

    // The answer must be a CLEAN decline, NOT the raw error dump.
    expect(r.declined).toBe(true);
    if (!r.declined) return;
    expect(r.reason).toBe("no-grounding");
    // The headline assertion: no raw error string anywhere in the answer.
    expect(r.answer).not.toContain("invalid_value");
    expect(r.answer).not.toContain("staleKind");
    expect(r.answer).not.toContain("INVALID_TOOL_INPUT");
    expect(r.answer).not.toContain(RAW_ZOD_ERROR);
    // It still carries the freshness stamp (degrade honestly, never blank).
    expect(r.freshness.label).toContain("as of last sync");
    // The loop breaks on the first hard dispatch error: exactly one dispatch, no oneshot-style re-plan.
    expect(dispatchQueryTool).toHaveBeenCalledTimes(1);
  });

  it("the loop re-plans after a RECOVERABLE compile decline and grounds a faithful answer (faithfulness gate stays green)", async () => {
    // A COMPILE decline (ok:true, declined, retryFeedback) IS recoverable: the loop feeds the typed cause
    // to the next decider step, which re-plans to semantic_search and grounds a cited answer. (A hard
    // dispatch error is NOT recoverable — see the test above.) The raw cause never reaches the answer.
    dispatchQueryTool
      .mockResolvedValueOnce({
        ok: true,
        data: { citations: [], declined: true, reason: "no-grounding", detail: "I could not turn that into a supported query.", retryFeedback: "find_stale: staleKind off-enum" },
      })
      .mockResolvedValue({
        ok: true,
        data: {
          citations: [
            {
              id: "fct_sec_1",
              statement: "The team enabled 2FA on all admin accounts on 2026-05-10.",
              breadcrumb: { provider: "gmail", externalId: "msg_x", permalink: "https://x" },
            },
          ],
          declined: false,
        },
      });

    const deps: RouterDeps = { dispatchLLM: classifyToInvalidFindStale() };
    const result = await routeAndAnswer(CTX, "anything about account security?", { deps });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;

    // A grounded answer, NOT a decline, and NOT the raw cause.
    expect(r.declined).toBe(false);
    expect(r.answer).not.toContain("staleKind");
    // The faithfulness gate kept the answer grounded in the returned citation.
    expect(r.citations.length).toBeGreaterThanOrEqual(1);
    expect(r.citations[0]?.statement).toContain("2FA");
  });
});

// The classifier prompt must TEACH the structured_query arg schema and inject the
// server date. A live-Ollama probe found that without this a real model routes to
// structured_query but emits off-schema args (source "emails", op "operator") that
// fail validation and DECLINE. These deterministic assertions lock the fix shape.
describe("classifier prompt: structured_query arg schema + injected date", () => {
  it("teaches the structured_query arg schema and injects today's date into the classifier call", async () => {
    let capturedSystem = "";
    let capturedUser = "";
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("query ROUTER")) {
          capturedSystem = input.system;
          capturedUser = input.messages.map((m) => m.content).join("\n");
          return {
            ok: true,
            data: {
              finalText: JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: {} }] }),
              finishReason: "end_turn",
              contractOk: true,
              contractRetries: 0,
            },
          };
        }
        return {
          ok: true,
          data: { finalText: "INSUFFICIENT_EVIDENCE", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      },
    };
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [] } });

    await routeAndAnswer(CTX, "how many emails did I receive this year", { deps });

    // The arg schema is taught (source enum + the email->episodes mapping + the worked example),
    // so a real model emits valid args instead of guessing "emails"/"operator".
    expect(capturedSystem).toMatch(/structured_query ARGS MUST/i);
    expect(capturedSystem).toContain("source=episodes");
    expect(capturedSystem).toContain('"tool":"structured_query"');
    // The server clock is injected so the model can resolve "this year" into a timeRange.
    expect(capturedUser).toContain("Today's date is 2026-06-02");
  });
});

// Live-Ollama probes against the seeded dev stack surfaced three classifier/compose
// failure modes a hermetic regex test misses. These assertions are intentionally
// WORDING-COUPLED smoke checks: they pin the exact prompt fragments that encode each
// fix, so an edit that drops the guidance fails CI. They cannot confirm a live model
// still routes correctly (only the live probe can); they are the cheap regression net
// for the prompt SHAPE. Reword the prompt -> update these on purpose.
describe("classifier prompt: live-model failure-mode guards", () => {
  it("ranks by personKey (person-merge), NOT participantHandle or participantEntityId", () => {
    // Phase 2 person-merge: the who-most ranking groups by personKey (the DENORMALIZED merge key that
    // collapses a person's addresses into one row), NOT participantHandle (which splits a person
    // across addresses) and NOT participantEntityId (usually null pre-resolution). It also FILTERS
    // isBulk=false so the ranking is human contacts, not no-reply / notification senders.
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    expect(sys).toContain("groupBy:['personKey']");
    expect(sys).not.toContain("groupBy:['participantHandle']");
    expect(sys).not.toContain("groupBy:['participantEntityId']");
    expect(sys).toMatch(/NOT participantHandle/i);
    expect(sys).toContain("{field:'isBulk',op:'eq',value:false}");
  });

  it("forbids a role/direction filter on source=episodes ('received' must not become role=RECIPIENT)", () => {
    // A live model read "received" as {role:'RECIPIENT'} on episodes, which has no role
    // column, so the compiler rejected it and the count declined. The prompt forbids it.
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    expect(sys).toMatch(/episodes has NO role column/i);
    expect(sys).toMatch(/received/i);
  });

  it("routes content-type questions on KIND, not a hardcoded provider", () => {
    // S1: a hardcoded provider rule (email -> GMAIL, calendar -> GOOGLE_CALENDAR) breaks the
    // day a non-Gmail / non-GCal provider connects (Outlook/M365, Calendly, Zoom). The
    // provider-agnostic dimension is the episode `kind`, which the compiler already supports.
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    expect(sys).toContain("{field:'kind',op:'eq',value:'EMAIL_THREAD'}");
    expect(sys).toContain("{field:'kind',op:'eq',value:'CALENDAR_EVENT'}");
    // The old hardcoded provider routing is GONE.
    expect(sys).not.toContain("value:'GMAIL'");
    expect(sys).not.toContain("value:'GOOGLE_CALENDAR'");
    expect(sys).not.toContain('value":"GMAIL"');
    expect(sys).not.toMatch(/filter on provider, NOT on kind/i);
  });

  it("compose prompt treats a precomputed count/ranking as a sufficient answer", () => {
    // Without this, qwen3.5 abstained (INSUFFICIENT_EVIDENCE) on '[sq_agg] ... count: 12'
    // because the cryptic line did not read as 'the answer'.
    const sys = __COMPOSE_SYSTEM_FOR_TESTS;
    expect(sys).toContain("sq_agg");
    expect(sys).toMatch(/precomputed count, aggregate, or ranking/i);
    expect(sys).toMatch(/Treat such a line as sufficient/i);
  });
});

// The classifier prompt hand-lists the source enum and the per-source allowed fields,
// which RESTATE the compiler's COLUMNS allowlist. Without a guard the two drift silently:
// add/rename a queryable column in COLUMNS and the prompt keeps teaching the stale field
// set with no compile error and no test failure. This test fails CI on drift, so the
// prompt and the compiler stay in sync (the maintainability fix for the duplication).
describe("classifier prompt stays in sync with the compiler COLUMNS allowlist and the EpisodeKind enum", () => {
  it("teaches the FULL EpisodeKind vocabulary from the enum (forward drift guard)", () => {
    // The kind vocabulary is injected from Object.values(EpisodeKind) (the single source of
    // truth), so adding a kind to the schema cannot leave the prompt teaching a stale set.
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    for (const k of Object.values(EpisodeKind)) {
      expect(sys, `prompt omits EpisodeKind ${k}`).toContain(k);
    }
  });

  it("every kind-clause literal the prompt teaches is a real EpisodeKind (reverse drift guard)", () => {
    // The injected vocabulary list cannot drift, but the prompt ALSO hand-writes kind values
    // in three forms: the single-quoted DSL clause ({field:'kind',op:'eq',value:'EMAIL_THREAD'}),
    // the JSON EXAMPLE ("value":"EMAIL_THREAD"), and bare prose (kind=EMAIL_THREAD). None are
    // enum-injected, so a kind rename would leave any of them stale and teach the model a
    // non-existent value. Assert EVERY hand-written kind literal is a real EpisodeKind, mirroring
    // the COLUMNS allowlist guard below.
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    const valid = new Set<string>(Object.values(EpisodeKind));
    const kindLiterals = [
      ...Array.from(sys.matchAll(/field:'kind',op:'eq',value:'([A-Z_]+)'/g), (m) => m[1] as string),
      ...Array.from(sys.matchAll(/"field":"kind","op":"eq","value":"([A-Z_]+)"/g), (m) => m[1] as string),
      ...Array.from(sys.matchAll(/\bkind=([A-Z_]+)/g), (m) => m[1] as string),
    ];
    expect(kindLiterals.length).toBeGreaterThan(0);
    for (const k of kindLiterals) {
      expect(valid.has(k), `prompt teaches kind '${k}' not in EpisodeKind`).toBe(true);
    }
  });

  it("every source named in the prompt's source enum is a real compiler source", () => {
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    const m = /source is ONE of:\s*([^.]+)\./.exec(sys);
    expect(m).not.toBeNull();
    const named = m![1].split(",").map((s) => s.trim());
    const real = new Set(Object.keys(COLUMNS));
    for (const src of named) {
      expect(real.has(src), `prompt names source "${src}" not in COLUMNS`).toBe(true);
    }
    // And the prompt enumerates ALL sources (no source silently undocumented).
    expect(named.sort()).toEqual([...real].sort());
  });

  it("every (source: field) the prompt teaches exists in COLUMNS[source]", () => {
    // Parse "Allowed fields per source: episodes(provider,kind,...); participants(...); ..."
    const sys = __CLASSIFIER_SYSTEM_FOR_TESTS;
    const block = /Allowed fields per source:\s*(.+?)\.\s/.exec(sys);
    expect(block).not.toBeNull();
    const groups = block![1].matchAll(/(\w+)\(([^)]*)\)/g);
    let checked = 0;
    for (const g of groups) {
      const source = g[1] as keyof typeof COLUMNS;
      expect(COLUMNS[source], `prompt teaches unknown source "${source}"`).toBeDefined();
      const allowed = new Set(COLUMNS[source]);
      for (const field of g[2].split(",").map((s) => s.trim()).filter(Boolean)) {
        expect(allowed.has(field), `prompt teaches ${source}.${field} not in COLUMNS`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
