// Unit (S4): a content-listing answer carries each item's TIME, not just its title. HERMETIC: the
// bus, freshness, and prisma are mocked; the plan + compose are injected. Proves that a
// semantic_search citation's occurredAt is folded into the compose EVIDENCE (so the model can state
// each item's time), and that the listing answer is surfaced. The live model's ROUTING of a listing
// question to semantic_search+dateFrom/dateTo is proven separately in s4-listing-live.integration.test.ts.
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
  requestId: "req_s4",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

const LISTING_PLAN = JSON.stringify({
  intent: "trivial",
  steps: [
    { tool: "semantic_search", args: { query: "meetings events", dateFrom: "2026-06-08", dateTo: "2026-06-22" } },
  ],
});

beforeEach(() => {
  conn.brain = [{ status: "READY", connectorType: { key: "google_calendar" } }]; // calendar connected
  conn.provider = [];
  dispatchQueryTool.mockReset();
});

describe("S4 content listing with times", () => {
  it("folds each item's occurredAt into the compose evidence so the answer can state times", async () => {
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: {
        citations: [
          { id: "c1", statement: "Product Review: Q3 roadmap", breadcrumb: null, occurredAt: "2026-06-10T17:00:00Z" },
          { id: "c2", statement: "1:1 with Erin", breadcrumb: null, occurredAt: "2026-06-17T15:00:00Z" },
        ],
        declined: false,
      },
    });

    let composeEvidence = "";
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("query ROUTER")) {
          return { ok: true, data: { finalText: LISTING_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        // compose: capture the evidence the model is given.
        composeEvidence = input.messages[0]!.content;
        return {
          ok: true,
          data: { finalText: "Product Review: Q3 roadmap [c1] and 1:1 with Erin [c2].", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      },
    };

    const result = await routeAndAnswer(CTX, "what meetings do I have coming up", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    // The TIME of each item reached the compose evidence (folded as "(at <iso>)").
    expect(composeEvidence).toContain("(at 2026-06-10T17:00:00Z) Product Review: Q3 roadmap");
    expect(composeEvidence).toContain("(at 2026-06-17T15:00:00Z) 1:1 with Erin");
    // The listing answer is surfaced with both items.
    expect(result.data.answer).toContain("Product Review");
    expect(result.data.answer).toContain("Erin");
  });

  it("a citation with NO occurredAt renders without a time prefix (non-dated tools unaffected)", async () => {
    dispatchQueryTool.mockResolvedValue({
      ok: true,
      data: { citations: [{ id: "f1", statement: "The refund window is 14 days.", breadcrumb: null }], declined: false },
    });
    let composeEvidence = "";
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("query ROUTER")) {
          return { ok: true, data: { finalText: LISTING_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        composeEvidence = input.messages[0]!.content;
        return { ok: true, data: { finalText: "The refund window is 14 days. [f1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };
    const result = await routeAndAnswer(CTX, "what is the refund policy", { deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(composeEvidence).toContain("[f1] The refund window is 14 days.");
    expect(composeEvidence).not.toContain("(at ");
  });
});
