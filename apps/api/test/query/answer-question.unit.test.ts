// Unit: the REAL answer_question tool body (stage/queryable-demo).
//
// Mocks the F1-scoped prisma (@connectai/database) and the F3 inference chokepoint
// (@connectai/inference) so the test exercises the body's logic without a DB or a
// live model:
//   - the retrieval query is workspace-scoped (carries ctx.workspaceId) and
//     filters to current APPROVED facts,
//   - the grounding prompt is handed to dispatchLLMCall,
//   - the result maps to { answer, citations, factsConsidered },
//   - a retrieval failure and an inference failure each surface a structured
//     AppResult error (never a throw across the boundary).
//
// The tool body is reached directly via answerQuestionTool.execute (the internal
// metadata). In production it is only reachable through dispatchToolCall; this
// unit test targets the body's logic in isolation.

import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock the scoped prisma. brainFact.findMany is the only call the body makes.
const findMany = vi.fn();
vi.mock("@connectai/database", () => ({
  prisma: { brainFact: { findMany: (...a: unknown[]) => findMany(...a) } },
  // The body reads BrainStatus.APPROVED for the where filter.
  BrainStatus: { PROPOSED: "PROPOSED", APPROVED: "APPROVED", REJECTED: "REJECTED" },
}));

// Mock the inference chokepoint.
const dispatchLLMCall = vi.fn();
vi.mock("@connectai/inference", () => ({
  dispatchLLMCall: (...a: unknown[]) => dispatchLLMCall(...a),
}));

// Import AFTER the mocks are registered.
const { answerQuestionTool } = await import(
  "../../src/application/services/query/answer-question-tool.js"
);

const CTX = {
  runCtx: {} as never,
  workspaceId: "wsp_test",
  proposedActionId: null,
  toolCallId: "tc_1",
  abortSignal: new AbortController().signal,
};

const FACT = {
  id: "fct_1",
  statement: "The Q3 board meeting is scheduled for 2026-07-15 at 10:00am.",
  breadcrumb: { provider: "google_calendar", externalId: "evt_x", permalink: "https://x" },
};

beforeEach(() => {
  findMany.mockReset();
  dispatchLLMCall.mockReset();
});

describe("answer_question tool body", () => {
  it("retrieves workspace-scoped facts and returns a grounded answer + citations", async () => {
    // First call (keyword-filtered) returns the matching fact.
    findMany.mockResolvedValueOnce([FACT]);
    dispatchLLMCall.mockResolvedValueOnce({
      ok: true,
      data: {
        finalText: "  The Q3 board meeting is on 2026-07-15 at 10:00am.  ",
        finishReason: "end_turn",
        contractOk: true,
        contractRetries: 0,
      },
    });

    const result = await answerQuestionTool.execute!(
      { question: "When is the Q3 board meeting?" },
      CTX,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as {
      answer: string;
      citations: { statement: string; breadcrumb: unknown }[];
      factsConsidered: number;
    };
    expect(data.answer).toBe("The Q3 board meeting is on 2026-07-15 at 10:00am.");
    expect(data.factsConsidered).toBe(1);
    expect(data.citations).toEqual([
      { statement: FACT.statement, breadcrumb: FACT.breadcrumb },
    ]);

    // The retrieval MUST be workspace-scoped (tenancy backstop, SR-2).
    const where = findMany.mock.calls[0][0].where;
    expect(where.workspaceId).toBe("wsp_test");
    expect(where.status).toBe("APPROVED");
    expect(where.validTo).toBeNull();

    // The grounding prompt was handed to the chokepoint with the workspace.
    const llmArg = dispatchLLMCall.mock.calls[0][0];
    expect(llmArg.workspaceId).toBe("wsp_test");
    expect(llmArg.system).toContain("Answer ONLY from the provided company facts");
    expect(llmArg.messages[0].content).toContain(FACT.statement);
  });

  it("falls back to the full current set when the keyword filter matches nothing", async () => {
    // Keyword-filtered call returns empty; fallback call returns the full set.
    findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([FACT]);
    dispatchLLMCall.mockResolvedValueOnce({
      ok: true,
      data: { finalText: "answer", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
    });

    const result = await answerQuestionTool.execute!(
      { question: "tell me something" },
      CTX,
    );
    expect(result.ok).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(2);
    // The fallback query is still workspace-scoped.
    expect(findMany.mock.calls[1][0].where.workspaceId).toBe("wsp_test");
  });

  it("surfaces a structured error when retrieval throws (no throw across the boundary)", async () => {
    findMany.mockRejectedValueOnce(new Error("db down"));

    const result = await answerQuestionTool.execute!(
      { question: "When is the Q3 board meeting?" },
      CTX,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("ANSWER_RETRIEVAL_FAILED");
    expect(dispatchLLMCall).not.toHaveBeenCalled();
  });

  it("propagates a structured inference error", async () => {
    findMany.mockResolvedValueOnce([FACT]);
    dispatchLLMCall.mockResolvedValueOnce({
      ok: false,
      error: { code: "LLM_PROVIDER_UNREACHABLE", message: "ollama down", statusHint: 503 },
    });

    const result = await answerQuestionTool.execute!(
      { question: "When is the Q3 board meeting?" },
      CTX,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("LLM_PROVIDER_UNREACHABLE");
  });
});
