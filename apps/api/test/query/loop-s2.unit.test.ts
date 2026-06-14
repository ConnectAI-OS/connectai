// Unit (S2): the agent loop's S2 controls -- per-step distillation (the decider sees a bounded view),
// the deterministic per-attribute capability gap, and multi-hop composition. HERMETIC (bus dispatch +
// freshness + prisma mocked; the decider + compose injected via RouterDeps). No em dashes (CLAUDE.md).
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
  __unqueryableAttribute_FOR_TESTS: unqueryableAttribute,
  UNQUERYABLE_ATTRIBUTE_KEYS,
  __CAVEAT_TEXT_FOR_TESTS: CAVEAT_TEXT,
} = await import("../../src/application/services/query/router.js");
import type { RouterDeps } from "../../src/application/services/query/router.js";
import { COLUMNS } from "../../src/application/services/query/tools/compile-structured-query.js";

const CTX = {
  requestId: "req_s2",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

const COUNT_PLAN = {
  intent: "trivial",
  steps: [{ tool: "structured_query", args: { source: "episodes", filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }], aggregate: { fn: "count" } } }],
};

/** A RouterDeps whose decider returns `decide(userText)` and whose compose echoes `composeText`. */
function decidingDeps(args: { decide: (userText: string) => unknown; composeText?: string }): RouterDeps {
  return {
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        const text = input.messages.map((m) => m.content).join("\n");
        return { ok: true, data: { finalText: JSON.stringify(args.decide(text)), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      }
      return { ok: true, data: { finalText: args.composeText ?? "ok [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
    },
  };
}

beforeEach(() => {
  conn.brain = [];
  conn.provider = [];
  dispatchQueryTool.mockReset();
});

describe("unqueryableAttribute descriptor", () => {
  it("recognizes unqueryable business attributes and ignores queryable fields / non-structured tools", () => {
    expect(unqueryableAttribute("structured_query", { aggregate: { fn: "sum", field: "amount" } })).toContain("amounts");
    expect(unqueryableAttribute("structured_query", { filters: [{ field: "due_date", op: "lt", value: "x" }] })).toContain("due dates");
    expect(unqueryableAttribute("structured_query", { orderBy: [{ key: "duration", dir: "desc" }] })).toContain("durations");
    expect(unqueryableAttribute("structured_query", { groupBy: ["assignee"] })).toContain("assignees");
    expect(unqueryableAttribute("structured_query", { timeRange: { field: "dueDate", from: "x" } })).toContain("due dates");
    // Queryable fields -> null.
    expect(unqueryableAttribute("structured_query", { aggregate: { fn: "sum", field: "messageCount" } })).toBeNull();
    expect(unqueryableAttribute("structured_query", { filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }] })).toBeNull();
    // A non-structured tool never gaps on an attribute (the word amount in a search query is fine).
    expect(unqueryableAttribute("semantic_search", { query: "amount of money owed" })).toBeNull();
  });

  it("exercises EVERY descriptor key (a deleted/mistyped key or label would not be caught otherwise)", () => {
    // One field-token per remaining map key, each through a different arg shape, asserting its label.
    expect(unqueryableAttribute("structured_query", { aggregate: { fn: "sum", field: "revenue" } })).toContain("revenue");
    expect(unqueryableAttribute("structured_query", { aggregate: { fn: "sum", field: "balance" } })).toContain("balances");
    expect(unqueryableAttribute("structured_query", { aggregate: { fn: "avg", field: "price" } })).toContain("prices");
    // 'end_time' exercises the separator-strip normalization onto the 'endtime' key.
    expect(unqueryableAttribute("structured_query", { orderBy: [{ key: "end_time", dir: "desc" }] })).toContain("end times");
    expect(unqueryableAttribute("structured_query", { filters: [{ field: "deadline", op: "lt", value: "x" }] })).toContain("due dates");
  });

  it("scans timeBucket.field and join.filters[].field (the field-bearing members the compiler also honors)", () => {
    expect(unqueryableAttribute("structured_query", { timeBucket: { field: "duration", unit: "week" } })).toContain("durations");
    expect(
      unqueryableAttribute("structured_query", { join: { on: "participant_episode", filters: [{ field: "amount", op: "gt", value: 100 }] } }),
    ).toContain("amounts");
    // A queryable timeBucket field (a real date column) still gaps on nothing.
    expect(unqueryableAttribute("structured_query", { timeBucket: { field: "occurredAt", unit: "month" } })).toBeNull();
  });

  it("does not throw on malformed (non-array / non-object) model output", () => {
    // args is UNVALIDATED model output: a garbage shape must yield null, never a throw (which would 500).
    expect(unqueryableAttribute("structured_query", { filters: "not-an-array", aggregate: 7, groupBy: { x: 1 }, join: "nope" })).toBeNull();
  });
});

describe("S2 agent loop controls", () => {
  it("per-attribute gap: a structured_query on an unqueryable attribute (amount) declines honestly, never dispatched", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const amountPlan = { intent: "trivial", steps: [{ tool: "structured_query", args: { source: "episodes", aggregate: { fn: "sum", field: "amount" } } }] };
    const result = await routeAndAnswer(CTX, "what revenue did we book", {
      deps: decidingDeps({ decide: () => amountPlan }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("amounts");
    // The honest per-attribute decline fires BEFORE dispatch (no compile-fail / no-grounding round-trip).
    expect(dispatchQueryTool).not.toHaveBeenCalled();
  });

  it("distill: the decider sees a TRUNCATED, line-capped view of the evidence, not the full raw body", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const longBody = "X".repeat(500);
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "c1", statement: longBody }], declined: false } });
    let step1DeciderEvidence = "";
    let composeEvidence = "";
    let m = 0;
    await routeAndAnswer(CTX, "q", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            if (m === 2) step1DeciderEvidence = input.messages.map((mm) => mm.content).join("\n");
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? COUNT_PLAN : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          composeEvidence = input.messages.map((mm) => mm.content).join("\n");
          return { ok: true, data: { finalText: "ok [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    // The DECIDER's view is truncated (the full 500-char body is absent; the truncation marker is present).
    expect(step1DeciderEvidence).not.toContain("X".repeat(300));
    expect(step1DeciderEvidence).toContain("...");
    expect(step1DeciderEvidence).toContain("[c1]");
    // The terminal COMPOSE still grounds on the FULL body (distillation is decider-only).
    expect(composeEvidence).toContain("X".repeat(500));
  });

  it("per-attribute gap declines EVEN WITH prior grounding (never fabricates a total from raw bodies)", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    // Step 0 grounds raw invoice TEXT containing a dollar amount.
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [{ id: "inv1", statement: "Invoice from Acme: total $4,200 due" }], declined: false } });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "invoices" } }] };
    const sumPlan = { intent: "trivial", steps: [{ tool: "structured_query", args: { source: "episodes", aggregate: { fn: "sum", field: "amount" } } }] };
    let m = 0;
    const result = await routeAndAnswer(CTX, "what is the total of my Acme invoices", {
      deps: decidingDeps({ decide: () => (++m === 1 ? searchPlan : sumPlan), composeText: "The total is $4,200 [inv1]" }),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The step-1 amount gap declines honestly even though step 0 grounded invoice text with a figure;
    // it must NOT fall through to a compose that sums the raw amounts (the confident-wrong-number guard).
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("amounts");
    expect(result.data.answer).not.toContain("4,200");
  });

  it("distill caps the decider view at the line limit and notes the remainder; compose still sees all", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, statement: `item ${i}` }));
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: many, declined: false } });
    let step1DeciderEvidence = "";
    let composeEvidence = "";
    let m = 0;
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    await routeAndAnswer(CTX, "q", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            if (m === 2) step1DeciderEvidence = input.messages.map((mm) => mm.content).join("\n");
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? searchPlan : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          composeEvidence = input.messages.map((mm) => mm.content).join("\n");
          return { ok: true, data: { finalText: "ok [c0]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    // The decider sees at most 12 evidence blocks + a remainder note; the terminal compose sees all 20.
    expect((step1DeciderEvidence.match(/BEGIN EVIDENCE/g) ?? []).length).toBe(12);
    expect(step1DeciderEvidence).toContain("more results not shown");
    expect((composeEvidence.match(/BEGIN EVIDENCE/g) ?? []).length).toBe(20);
  });

  it("distill on a 0-citation step shows the decider an explicit empty marker", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations: [], declined: false } });
    let step1Ev = "";
    let m = 0;
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    await routeAndAnswer(CTX, "q", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            if (m === 2) step1Ev = input.messages.map((mm) => mm.content).join("\n");
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? searchPlan : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "n/a", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(step1Ev).toContain("(no matching evidence)");
  });

  it("multi-hop: the loop chains two distinct tools and composes over BOTH", async () => {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    let n = 0;
    dispatchQueryTool.mockImplementation(async () => {
      n += 1;
      if (n === 1) return { ok: true, data: { citations: [{ id: "s1", statement: "a topic" }], declined: false } };
      return { ok: true, data: { citations: [{ id: "q1", statement: "count: 9" }], declined: false } };
    });
    let composeEvidence = "";
    let m = 0;
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "topics" } }] };
    const result = await routeAndAnswer(CTX, "what topics and how many", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            const decision = m === 1 ? searchPlan : m === 2 ? COUNT_PLAN : { intent: "answer" };
            return { ok: true, data: { finalText: JSON.stringify(decision), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          composeEvidence = input.messages.map((mm) => mm.content).join("\n");
          return { ok: true, data: { finalText: "topics and 9 [s1] [q1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(dispatchQueryTool).toHaveBeenCalledTimes(2); // two distinct hops
    expect(composeEvidence).toContain("a topic");
    expect(composeEvidence).toContain("count: 9");
    expect(result.data.declined).toBe(false);
  });

  it("per-attribute gap fires on a single-step decider plan, never fabricating a total", async () => {
    // The whole point of the per-attribute guard is the confident-wrong-number safety: a decider that
    // routes a sum-over-amount structured_query must decline before dispatch, never letting compose
    // fabricate a figure from raw bodies.
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const amountPlan = { intent: "trivial", steps: [{ tool: "structured_query", args: { source: "episodes", aggregate: { fn: "sum", field: "amount" } } }] };
    const result = await routeAndAnswer(CTX, "what is the total of my invoices", {
      deps: {
        dispatchLLM: async (input) => {
          // The loop decider is identified by "LOOP MODE"; compose would otherwise fabricate a figure.
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify(amountPlan), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "The total is $4,200 [sq_agg]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).toContain("amounts");
    expect(result.data.answer).not.toContain("4,200");
    expect(dispatchQueryTool).not.toHaveBeenCalled(); // declined before any dispatch / compile round-trip
  });

  it("loop collapses a multi-step decider plan to step[0] and gap-scans it: an unqueryable-amount first step declines before any dispatch", async () => {
    // CON-45: the loop has no whole-plan pre-scan (it never commits to a multi-step plan — each step is
    // re-decided and re-scanned one at a time). The safety property the old oneshot whole-plan scan
    // protected — never dispatching a raw-body search whose amounts compose could sum — is upheld here by
    // parseAgentDecision collapsing ANY multi-step decider output to step[0], which the per-step gap scan
    // then declines. So a decider that emits a composite plan led by the unqueryable amount declines
    // before any dispatch. (The complementary case — a LATER step naming the amount after an earlier
    // grounding step — is the "declines EVEN WITH prior grounding" loop test above.)
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    const compositePlanAmountFirst = {
      intent: "composite",
      steps: [
        { tool: "structured_query", args: { source: "episodes", aggregate: { fn: "sum", field: "amount" } } },
        { tool: "semantic_search", args: { query: "invoices" } },
      ],
    };
    const result = await routeAndAnswer(CTX, "total my invoices and find them", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify(compositePlanAmountFirst), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "The total is $4,200 [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("capability-gap");
    expect(result.data.answer).not.toContain("4,200");
    expect(dispatchQueryTool).not.toHaveBeenCalled(); // step[0] is the amount gap: declined before any dispatch
  });
});

describe("UNQUERYABLE_ATTRIBUTES drift guard", () => {
  it("every unqueryable key is absent from the compiler COLUMNS allowlist (so making one queryable fails CI)", () => {
    // The map is a hand-curated SECOND list of fields the compiler CANNOT target. If the substrate epic
    // makes an attribute queryable by adding its column to COLUMNS without deleting the key here, the
    // router would wrongly keep declining a now-queryable field. This pins the invariant: keys disjoint
    // from every COLUMNS[source] (compared under the same normalization unqueryableAttribute uses).
    const norm = (v: string): string => v.toLowerCase().replace(/[_\s-]/g, "");
    const queryable = new Set<string>();
    for (const cols of Object.values(COLUMNS)) for (const c of cols) queryable.add(norm(c));
    for (const key of UNQUERYABLE_ATTRIBUTE_KEYS) {
      expect(queryable.has(key), `'${key}' is now in COLUMNS but still listed as unqueryable`).toBe(false);
    }
  });
});

describe("distill boundary", () => {
  // distill truncates a citation statement at DISTILL_CHARS (240) and caps the decider view at
  // DISTILL_MAX_LINES (12). Drive a single-hop loop and capture the step-1 decider evidence to assert
  // the threshold behavior exactly (the existing tests only use 500 chars / 20 citations, well past it).
  async function deciderViewFor(citations: Array<{ id: string; statement: string }>): Promise<string> {
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({ ok: true, data: { citations, declined: false } });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    let step1 = "";
    let m = 0;
    await routeAndAnswer(CTX, "q", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            m += 1;
            if (m === 2) step1 = input.messages.map((mm) => mm.content).join("\n");
            return { ok: true, data: { finalText: JSON.stringify(m === 1 ? searchPlan : { intent: "answer" }), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          return { ok: true, data: { finalText: "ok [c0]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        },
      },
    });
    return step1;
  }

  it("a statement AT the 240-char limit is NOT truncated; ONE over IS", async () => {
    const at = await deciderViewFor([{ id: "c0", statement: "A".repeat(240) }]);
    expect(at).toContain("A".repeat(240));
    expect(at).not.toContain("..."); // exactly at the boundary, no ellipsis

    const over = await deciderViewFor([{ id: "c0", statement: "B".repeat(241) }]);
    expect(over).toContain("..."); // one past the boundary, truncated
    expect(over).not.toContain("B".repeat(241));
  });

  it("exactly 12 citations show NO remainder footer; 13 show a '+1 more' footer", async () => {
    const twelve = await deciderViewFor(Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, statement: `i${i}` })));
    expect((twelve.match(/BEGIN EVIDENCE/g) ?? []).length).toBe(12);
    expect(twelve).not.toContain("more results not shown");

    const thirteen = await deciderViewFor(Array.from({ length: 13 }, (_, i) => ({ id: `c${i}`, statement: `i${i}` })));
    expect((thirteen.match(/BEGIN EVIDENCE/g) ?? []).length).toBe(12);
    expect(thirteen).toContain("+1 more results not shown");
  });
});

// Fix 3 (outage-aware query): an inference OUTAGE (the overload/credit circuit) must NOT render as the
// generic "I could not find an answer in your connected data" no-grounding decline. The prod incident:
// the gateway ran out of credits, so EVERY compose call failed with LLM_PROVIDER_OVERLOAD and the user
// saw a "no data" message when the truth was "the analysis engine is temporarily down".
describe("Fix 3: an inference outage surfaces a distinct 'service-unavailable' decline", () => {
  it("a final-compose failure from the overload/credit circuit declines as service-unavailable, not no-grounding", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    // Retrieval grounds a citation, so the router reaches the compose step.
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "A relevant email about the Q4 renewal." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "renewal" } }] };

    const result = await routeAndAnswer(CTX, "what is the status of the renewal", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) {
            return { ok: true, data: { finalText: JSON.stringify(searchPlan), finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
          }
          // The final compose hits the open overload/credit circuit (the prod failure mode).
          return {
            ok: false,
            error: { code: "LLM_PROVIDER_OVERLOAD", message: "overload circuit open; refusing call during cooldown", statusHint: 429 },
          };
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("service-unavailable");
  });
});

// Floor rethink (LLM-as-arbiter): the best-effort-vs-decline decision is no longer gated by an absolute
// dense-relevance threshold (which was calibrated for mxbai and breaks on prod openai-3-small@1024).
// When retrieval returns candidates and the primary compose cannot confidently ground, the best-effort
// rescue compose ALWAYS attempts; the decline is the MODEL's INSUFFICIENT_EVIDENCE judgment, not a sim
// threshold. The faithfulness gate stays the hard anti-fabrication floor.
const planResp = (plan: unknown) => ({
  ok: true as const,
  data: { finalText: JSON.stringify(plan), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
});
const textResp = (finalText: string) => ({
  ok: true as const,
  data: { finalText, finishReason: "end_turn", contractOk: true, contractRetries: 0 },
});
describe("Floor rethink: best-effort is gated by the model's judgment, not an absolute relevance threshold", () => {
  it.each([
    ["LOW relevance (0.1)", 0.1 as number | undefined],
    ["UNDEFINED relevance (exact-lookup tool)", undefined as number | undefined],
    ["HIGH relevance (0.9)", 0.9 as number | undefined],
  ])(
    "attempts the rescue and returns a CAVEATED answer when the rescue grounds, regardless of relevance: %s",
    async (_label, rel) => {
      conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
      conn.provider = [{ provider: "GMAIL", status: "READY" }];
      dispatchQueryTool.mockResolvedValue({
        ok: true,
        data: {
          citations: [
            { id: "c1", statement: "Staffing plan: 7 full-time employees.", ...(rel !== undefined ? { relevance: rel } : {}) },
          ],
          declined: false,
        },
      });
      const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
      const result = await routeAndAnswer(CTX, "what is the staffing plan", {
        deps: {
          dispatchLLM: async (input) => {
            if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
            // The primary compose cannot confidently ground; the BEST-EFFORT rescue grounds + cites.
            // The "BEST-EFFORT" token is the distinguishing marker in BESTEFFORT_COMPOSE_SYSTEM (router.ts)
            // and is absent from the primary COMPOSE_SYSTEM; a prompt reword would fail this test loudly.
            if (input.system.includes("BEST-EFFORT")) return textResp("The team is 7 full-time employees. [c1]");
            return textResp("INSUFFICIENT_EVIDENCE");
          },
        },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // NOT declined, even at low/undefined relevance (the old floor would have declined here).
      expect(result.data.declined).toBe(false);
      if (result.data.declined) return; // narrows the RoutedResult union (no structural cast)
      expect(result.data.caveat).toBe(CAVEAT_TEXT); // the FIXED, non-model-authored caveat sentence
      expect(result.data.citations.length).toBeGreaterThan(0);
    },
  );

  it("honestly declines when the rescue compose ITSELF judges the evidence unrelated (INSUFFICIENT), at low relevance", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Unrelated newsletter spam.", relevance: 0.1 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // BOTH the primary and the best-effort rescue judge the evidence unrelated.
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("no-grounding");
  });

  it("the faithfulness gate still holds: a rescue answer citing a non-returned id is DROPPED, not surfaced", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Staffing plan: 7 full-time employees.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    const fabricated = "The team has 42 people and a $9M budget. [c_FABRICATED]";
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // Primary insufficient; the rescue cites an id NOT in the returned set (fabrication attempt).
          if (input.system.includes("BEST-EFFORT")) return textResp(fabricated);
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true); // the unfaithful answer is rejected, not surfaced
    expect(result.data.reason).toBe("no-grounding");
    expect(result.data.answer).not.toContain("42"); // the fabricated content never reaches the user
  });

  it("a rescue-compose inference OUTAGE surfaces service-unavailable, not no-grounding (mirrors the primary path)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Staffing plan: 7 full-time employees.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("BEST-EFFORT")) {
            return { ok: false, error: { code: "LLM_PROVIDER_OVERLOAD", message: "overload circuit open", statusHint: 429 } };
          }
          return textResp("INSUFFICIENT_EVIDENCE"); // primary insufficient -> rescue runs -> rescue outage
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("service-unavailable");
  });

  it("a NON-outage rescue-compose failure stays an honest no-grounding decline (not service-unavailable)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Staffing plan: 7 full-time employees.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("BEST-EFFORT")) {
            // A NON-outage failure (not an overload/credit/embedding code) must NOT map to
            // service-unavailable; it stays an honest no-grounding decline.
            return { ok: false, error: { code: "SOME_OTHER_FAILURE", message: "transient", statusHint: 500 } };
          }
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("no-grounding");
  });
});

describe("CON-97: best-effort RELAY backstop engages on on-topic content when the weak model over-refuses", () => {
  it("primary + best-effort BOTH refuse, but the evidence is ON-TOPIC: a RELAY compose grounds + caveats (no hard decline)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      // The retrieved passage IS the answer and shares salient terms ("staffing", "plan") with the question.
      data: { citations: [{ id: "c1", statement: "The staffing plan calls for 7 engineers.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    let relayCalls = 0;
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) {
            relayCalls++;
            return textResp("The staffing plan calls for 7 engineers. [c1]");
          }
          // BOTH the primary COMPOSE and the BEST-EFFORT rescue refuse (the weak self-host failure mode).
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(relayCalls).toBe(1); // the relay backstop actually ran
    expect(result.data.declined).toBe(false); // best-effort engaged instead of hard-declining
    if (result.data.declined) return;
    expect(result.data.caveat).toBe(CAVEAT_TEXT); // surfaced WITH the load-bearing caveat
    expect(result.data.answer).toContain("7 engineers");
    expect(result.data.citations.length).toBeGreaterThan(0);
  });

  it("does NOT run the relay when the evidence is genuinely OFF-TOPIC (no shared salient term): honest decline", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Unrelated newsletter spam.", relevance: 0.1 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    let relayCalls = 0;
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) {
            relayCalls++;
            return textResp("should not be reached [c1]");
          }
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(relayCalls).toBe(0); // off-topic gate prevents the backstop (genuinely off-topic -> decline)
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("no-grounding");
  });

  it("the relay's OWN faithfulness gate still holds: a relay citing a non-returned id is rejected, not surfaced", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "The staffing plan calls for 7 engineers.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) return textResp("The team has 42 people. [c_FABRICATED]");
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("no-grounding");
    expect(result.data.answer).not.toContain("42"); // fabricated content never reaches the user
  });

  it("an on-topic relay-compose OUTAGE surfaces service-unavailable, not no-grounding", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "The staffing plan calls for 7 engineers.", relevance: 0.2 }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "staffing" } }] };
    const result = await routeAndAnswer(CTX, "what is the staffing plan", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) {
            return { ok: false, error: { code: "LLM_PROVIDER_OVERLOAD", message: "overload", statusHint: 429 } };
          }
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true);
    expect(result.data.reason).toBe("service-unavailable");
  });
});

// CON-103: the weak self-host tier (qwen2.5:1.5b/3b) writes a CORRECT, grounded answer but omits the
// inline [id] citation brackets, so the faithfulness gate failed for "no citations" and the path
// HARD-DECLINED with no caveat (the CON-97 sibling path). The fix distinguishes "no brackets emitted"
// (a weak-model formatting failure, surfaced as best-effort-with-caveat on on-topic evidence) from
// "cited a fabricated id" (the anti-fabrication floor, which still declines on every tier).
describe("CON-103: an on-topic answer that omits [id] brackets is best-effort-with-caveat, not a hard decline", () => {
  it("rescue path: primary + rescue write grounded prose with NO [id] cites on ON-TOPIC evidence -> caveat, not decline", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "CON-78 is the connector MVP, Phase 1 of the Paperclip work." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "CON-78" } }] };
    let relayCalls = 0;
    const result = await routeAndAnswer(CTX, "What is CON-78?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) {
            relayCalls++;
            return textResp("relay should not be needed [c1]");
          }
          // BOTH the primary COMPOSE and the BEST-EFFORT rescue write a correct, grounded answer
          // but omit the [id] brackets (the exact weak-tier failure captured in the CON-103 traces).
          if (input.system.includes("BEST-EFFORT")) return textResp("CON-78 is the connector MVP that has been built and shipped.");
          return textResp("CON-78 is Phase 1 of the Connector MVP in the Paperclip project.");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false); // best-effort engaged instead of the silent hard decline
    if (result.data.declined) return;
    expect(result.data.caveat).toBe(CAVEAT_TEXT); // the load-bearing caveat IS present (was the bug: no caveat)
    expect(result.data.answer).toContain("connector MVP"); // the grounded answer reaches the owner
    expect(result.data.citations.length).toBeGreaterThan(0); // retrieved evidence surfaced citation-tolerantly
    expect(relayCalls).toBe(0); // the rescue already grounded; no extra relay compose needed
  });

  it("rescue path: a no-[id] answer on OFF-TOPIC evidence still declines (no ungrounded best-effort)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "gmail" } }];
    conn.provider = [{ provider: "GMAIL", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "Quarterly newsletter about office coffee and recipes." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "x" } }] };
    const result = await routeAndAnswer(CTX, "What is CON-78?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // Grounded-looking but no [id] brackets, and the evidence shares NO salient term with "CON-78".
          if (input.system.includes("BEST-EFFORT")) return textResp("This appears to be about office coffee.");
          return textResp("This appears to be about office coffee.");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true); // off-topic + no citations -> honest decline, never an unbacked answer
    expect(result.data.reason).toBe("no-grounding");
  });

  it("rescue path: a FABRICATED id still hard-declines (anti-fabrication floor), no caveat shortcut", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "CON-78 is the connector MVP, Phase 1 of the Paperclip work." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "CON-78" } }] };
    const result = await routeAndAnswer(CTX, "What is CON-78?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // The rescue cites an id that was NEVER returned: this is fabrication, not a missing bracket.
          if (input.system.includes("BEST-EFFORT")) return textResp("CON-78 shipped with a $9M budget and 42 staff. [c_FABRICATED]");
          return textResp("CON-78 is Phase 1 of the Connector MVP.");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true); // the fabricated-id answer is rejected
    expect(result.data.reason).toBe("no-grounding");
    expect(result.data.answer ?? "").not.toContain("42"); // fabricated content never reaches the owner
  });

  it("relay path: an on-topic relay that omits [id] brackets is also surfaced (the relay no longer dead-ends on no-citations)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "CON-78 is blocked on CON-90 (live e2e)." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "blocked" } }] };
    let relayCalls = 0;
    const result = await routeAndAnswer(CTX, "What is blocked in CON-78?", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          if (input.system.includes("RELAY MODE")) {
            relayCalls++;
            // The relay grounds on-topic but (like the weak primary/rescue) omits the [id] bracket.
            return textResp("CON-78 is blocked on the live end-to-end verification work.");
          }
          // Primary AND best-effort rescue both refuse with the INSUFFICIENT token (over-refusal).
          return textResp("INSUFFICIENT_EVIDENCE");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(relayCalls).toBe(1); // the relay ran (primary + rescue both refused, evidence on-topic)
    expect(result.data.declined).toBe(false); // and its no-[id] grounded answer is surfaced, not re-declined
    if (result.data.declined) return;
    expect(result.data.caveat).toBe(CAVEAT_TEXT);
    expect(result.data.answer).toContain("blocked");
    expect(result.data.citations.length).toBeGreaterThan(0);
  });

  it("a Markdown LINK in the answer ([CON-78](/CON/issues/CON-78)) is NOT mistaken for a fabricated citation: surfaced best-effort", async () => {
    // Live CON-103 follow-up: the ingested PAPERCLIP content is full of issue links, and the weak model
    // reproduces them. The ONLY bracket here is a Markdown link LABEL, not an evidence-id citation. Before
    // the (?!\() lookahead, "[CON-78]" was read as a cited id, "CON-78" is absent from the returned set,
    // and this grounded answer was hard-declined as "fabricated" (still failing 5/5 live on qwen2.5:1.5b
    // after the no-citations fix).
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "CON-82 is blocked by CON-78 and auto-resumes on blockers-resolved." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "blocked" } }] };
    const result = await routeAndAnswer(CTX, "what is blocked in the Paperclip connector work", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // The rescue grounds the answer but writes the issue reference as a Markdown link (no real cite).
          if (input.system.includes("BEST-EFFORT")) return textResp("Blocked by [CON-78](/CON/issues/CON-78). Auto-resumes on blockers-resolved.");
          return textResp("Some uncited prose.");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false); // grounded answer surfaced, not mis-declined as fabricated
    if (result.data.declined) return;
    expect(result.data.caveat).toBe(CAVEAT_TEXT);
    expect(result.data.answer).toContain("CON-78");
    expect(result.data.citations.length).toBeGreaterThan(0);
  });

  it("a Markdown link AND a genuinely fabricated bare [c_FAKE] cite together still hard-declines (link is ignored, fake id is caught)", async () => {
    conn.brain = [{ status: "READY", connectorType: { key: "paperclip" } }];
    conn.provider = [{ provider: "PAPERCLIP", status: "READY" }];
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "c1", statement: "CON-82 is blocked by CON-78." }], declined: false },
    });
    const searchPlan = { intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "blocked" } }] };
    const result = await routeAndAnswer(CTX, "what is blocked in the Paperclip connector work", {
      deps: {
        dispatchLLM: async (input) => {
          if (input.system.includes("LOOP MODE")) return planResp(searchPlan);
          // The link is excluded, but the bare [c_FAKE] is a real fabricated evidence id -> must decline.
          if (input.system.includes("BEST-EFFORT")) return textResp("Blocked by [CON-78](/CON/issues/CON-78), and 42 people [c_FAKE].");
          return textResp("Some uncited prose.");
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(true); // the genuine fabrication is still caught
    if (!result.data.declined) return;
    expect(result.data.reason).toBe("no-grounding");
    expect(result.data.answer ?? "").not.toContain("42");
  });
});
