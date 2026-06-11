// Unit: the compose model is told WHOSE workspace it is answering for, so a self-referential question
// ("what do you know about AsterOps") is reasoned as "summarize this workspace's own data" instead of
// "find chunks that literally name the token AsterOps" (which made the model decline INSUFFICIENT_EVIDENCE
// even though the connected-tool data IS the company's own data). HERMETIC: the bus, freshness, and
// prisma are mocked; the plan + compose are injected via RouterDeps. The live model behavior (the same
// evidence flipping from a decline to a cited answer once identity is present) is proven separately.
// No em dashes (CLAUDE.md).
import { describe, expect, it, vi, beforeEach } from "vitest";

const conn = vi.hoisted(() => ({
  brain: [] as Array<{ status: string; connectorType: { key: string } }>,
  provider: [] as Array<{ provider: string; status: string }>,
  workspaceName: "AsterOps" as string | null,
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
    workspace: {
      findUnique: async () =>
        conn.workspaceName === null ? null : { name: conn.workspaceName },
    },
  }),
}));

const { routeAndAnswer } = await import("../../src/application/services/query/router.js");
import type { RouterDeps } from "../../src/application/services/query/router.js";

const CTX = {
  requestId: "req_identity",
  actor: { userId: "usr_test", workspaceId: "wsp_test" },
  now: new Date("2026-06-08T00:00:00Z"),
} as const;

const SEMANTIC_PLAN = JSON.stringify({
  intent: "trivial",
  steps: [{ tool: "semantic_search", args: { query: "AsterOps" } }],
});

// The owner's OWN data: a Notion note that never literally names "AsterOps" (the company is the
// workspace, so its tools' content is implicitly about it). This is the exact shape that made the
// pre-fix compose decline.
function groundedOwnData(): void {
  dispatchQueryTool.mockResolvedValue({
    ok: true,
    data: {
      citations: [
        { id: "c1", statement: "Mobile App Launch: ship a best-in-class mobile experience by Q4.", breadcrumb: null },
        { id: "c2", statement: "Q2 planning: we are probably trying to do too much this quarter.", breadcrumb: null },
      ],
      declined: false,
    },
  });
}

beforeEach(() => {
  conn.brain = [{ status: "READY", connectorType: { key: "notion" } }]; // Notion connected
  conn.provider = [];
  conn.workspaceName = "AsterOps";
  dispatchQueryTool.mockReset();
});

describe("workspace identity in the compose prompt", () => {
  it("names the workspace in the compose system so the model treats the evidence as the company's own data", async () => {
    groundedOwnData();
    let composeSystem = "";
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("query ROUTER")) {
          return { ok: true, data: { finalText: SEMANTIC_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        composeSystem = input.system;
        return { ok: true, data: { finalText: "AsterOps is launching a mobile app by Q4. [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };

    const result = await routeAndAnswer(CTX, "what do you know about AsterOps?", { deps, loopMode: "oneshot" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The compose model was told the workspace name and that the evidence is the workspace's own data.
    expect(composeSystem).toContain("AsterOps");
    expect(composeSystem.toLowerCase()).toContain("own");
  });

  it("omits the identity framing when the workspace name is unavailable (no crash, no fabricated name)", async () => {
    conn.workspaceName = null;
    groundedOwnData();
    let composeSystem = "";
    const deps: RouterDeps = {
      dispatchLLM: async (input) => {
        if (input.system.includes("query ROUTER")) {
          return { ok: true, data: { finalText: SEMANTIC_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
        }
        composeSystem = input.system;
        return { ok: true, data: { finalText: "Launching a mobile app by Q4. [c1]", finishReason: "end_turn", contractOk: true, contractRetries: 0 } };
      },
    };

    const result = await routeAndAnswer(CTX, "what do you know about us?", { deps, loopMode: "oneshot" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // No workspace name -> no identity block (we never invent a name), but the prompt is still valid.
    expect(composeSystem).toContain("You are ConnectAI");
    expect(composeSystem).not.toContain("the workspace named");
  });
});
