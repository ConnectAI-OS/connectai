// embed() chokepoint tests. Hermetic: @connectai/database is mocked so the budget
// gate reads a fake Workspace row (no Postgres), and the embed runner is stubbed
// so no network / Ollama is touched. Covers: provider routing + deterministic
// vectors, the dimension assertion (== catalog dimensions), Ollama-unreachable
// -> ERROR_LLM_PROVIDER_UNREACHABLE, the budget gate firing, and the
// embed-over-derived-text guard (an email in the input is rejected in non-prod).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findFirstMock = vi.fn();
vi.mock("@connectai/database", () => ({
  prisma: {
    workspace: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

import {
  embed,
  embedRaw,
  ERROR_EMBEDDING_DIMENSION_MISMATCH,
  ERROR_EMBEDDING_INPUT_REJECTED,
  ERROR_EMBEDDING_CONTEXT_OVERFLOW,
  ERROR_EMBEDDING_INFERENCE,
  isEmbeddingContextOverflowMessage,
} from "../embed.js";
import { __setEmbedRunnerForTests } from "../embed.js";
import { COBRAIN_EMBEDDING_DIM } from "../models.js";
import { BUDGET_ERROR_CODE } from "../budget.js";
import { ERROR_LLM_PROVIDER_UNREACHABLE } from "../dispatch-llm.js";

function noLimitWorkspace() {
  findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: null });
}

/** A deterministic vector of the pinned dim. */
function fakeVector(seed: number): number[] {
  return Array.from({ length: COBRAIN_EMBEDDING_DIM }, (_, i) => ((seed + i) % 7) / 7);
}

beforeEach(() => {
  findFirstMock.mockReset();
  process.env["NODE_ENV"] = "test";
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  __setEmbedRunnerForTests(null);
});

afterEach(() => {
  __setEmbedRunnerForTests(null);
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
});

describe("embed() provider routing + dimensions", () => {
  it("routes to the stubbed runner and returns one correctly-dimensioned vector per text", async () => {
    noLimitWorkspace();
    __setEmbedRunnerForTests(async (params) => params.texts.map((_, i) => fakeVector(i)));

    const result = await embed({
      workspaceId: "ws_1",
      texts: ["a derived passage", "another derived passage"],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.vectors).toHaveLength(2);
    expect(result.data.dimensions).toBe(COBRAIN_EMBEDDING_DIM);
    expect(result.data.vectors[0]).toHaveLength(COBRAIN_EMBEDDING_DIM);
    // The resolved dev model is mxbai-embed-large (env-overridable).
    expect(result.data.model).toBe("mxbai-embed-large");
  });

  it("fails closed when the runner returns a vector of the wrong dimension", async () => {
    noLimitWorkspace();
    __setEmbedRunnerForTests(async () => [[0.1, 0.2, 0.3]]); // 3 dims, not the pinned dim

    const result = await embed({ workspaceId: "ws_1", texts: ["derived"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_DIMENSION_MISMATCH);
  });
});

describe("embed() fail-closed envelope", () => {
  it("maps an Ollama-unreachable runner throw to ERROR_LLM_PROVIDER_UNREACHABLE", async () => {
    noLimitWorkspace();
    // Simulate the unreachable path: the real ollamaEmbedRunner throws an
    // EmbedOllamaUnreachableError; here we drive the live (non-stubbed) runner by
    // pointing at a dead port so fetch rejects.
    __setEmbedRunnerForTests(null);
    process.env["OLLAMA_BASE_URL"] = "http://127.0.0.1:1"; // nothing listening

    const result = await embed({ workspaceId: "ws_1", texts: ["derived passage"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_LLM_PROVIDER_UNREACHABLE);
    delete process.env["OLLAMA_BASE_URL"];
  });

  it("maps a context-overflow runner throw to the structured ERROR_EMBEDDING_CONTEXT_OVERFLOW (S10)", async () => {
    noLimitWorkspace();
    __setEmbedRunnerForTests(async () => {
      throw new Error('Ollama /api/embeddings returned HTTP 500: {"error":"the input length exceeds the context length"}');
    });
    const result = await embed({ workspaceId: "ws_1", texts: ["x".repeat(10000)] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The overflow gets its OWN code so the embed-fit backstop need not substring-match downstream.
    expect(result.error.code).toBe(ERROR_EMBEDDING_CONTEXT_OVERFLOW);
  });

  it("maps a NON-overflow runner throw to the generic ERROR_EMBEDDING_INFERENCE (S10)", async () => {
    noLimitWorkspace();
    __setEmbedRunnerForTests(async () => {
      throw new Error("Ollama /api/embeddings: malformed response");
    });
    const result = await embed({ workspaceId: "ws_1", texts: ["a short body"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_INFERENCE);
  });

  it("denies an over-budget workspace before any runner call (budget gate)", async () => {
    // dailySynthesisBudget = 0 exhausts the synthesis/embedding ceiling.
    findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: 0 });
    const runner = vi.fn(async () => [fakeVector(0)]);
    __setEmbedRunnerForTests(runner);

    const result = await embed({ workspaceId: "ws_1", texts: ["derived"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("embed() over-derived-text guard", () => {
  it("rejects input that still contains an email address (non-prod tripwire)", async () => {
    noLimitWorkspace();
    const runner = vi.fn(async () => [fakeVector(0)]);
    __setEmbedRunnerForTests(runner);

    const result = await embed({
      workspaceId: "ws_1",
      texts: ["please email jane.doe@acme.com about this"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_INPUT_REJECTED);
    expect(runner).not.toHaveBeenCalled();
  });

  it("rejects empty input", async () => {
    noLimitWorkspace();
    const result = await embed({ workspaceId: "ws_1", texts: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_INPUT_REJECTED);
  });
});

describe("embedRaw() governed-raw path (database rules section 2)", () => {
  it("embeds raw text containing an email address WITHOUT tripping the email reject", async () => {
    noLimitWorkspace();
    const runner = vi.fn(async (params: { texts: readonly string[] }) =>
      params.texts.map((_, i) => fakeVector(i)),
    );
    __setEmbedRunnerForTests(runner);

    // The SAME input that the default path rejects (an address) is embedded on the raw path.
    const result = await embedRaw({
      workspaceId: "ws_1",
      texts: ["Wire $4.2M, contact deal@acme.example before Friday. Invoice INV-77123."],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The runner WAS called (the guard did not short-circuit) and the dim assertion held.
    expect(runner).toHaveBeenCalledTimes(1);
    expect(result.data.vectors).toHaveLength(1);
    expect(result.data.dimensions).toBe(COBRAIN_EMBEDDING_DIM);
    expect(result.data.vectors[0]).toHaveLength(COBRAIN_EMBEDDING_DIM);
  });

  it("KEEPS the email reject on the DEFAULT path (the relaxation is scoped to raw, not global)", async () => {
    noLimitWorkspace();
    const runner = vi.fn(async () => [fakeVector(0)]);
    __setEmbedRunnerForTests(runner);
    // raw:false (default) still rejects an address: the raw branch did not weaken the global guard.
    const result = await embed({
      workspaceId: "ws_1",
      texts: ["please email jane.doe@acme.com about this"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_INPUT_REJECTED);
    expect(runner).not.toHaveBeenCalled();
  });

  it("KEEPS the dimension fail-closed assertion on the raw path", async () => {
    noLimitWorkspace();
    __setEmbedRunnerForTests(async () => [[0.1, 0.2, 0.3]]); // wrong dim, even for raw
    const result = await embedRaw({ workspaceId: "ws_1", texts: ["raw body with deal@acme.example"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_DIMENSION_MISMATCH);
  });

  it("KEEPS the budget gate on the raw path (denies an over-budget workspace before the runner)", async () => {
    // Zero daily synthesis budget -> the embedding budget kind is denied before any runner call.
    findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: 0 });
    const runner = vi.fn(async () => [fakeVector(0)]);
    __setEmbedRunnerForTests(runner);
    const result = await embedRaw({ workspaceId: "ws_1", texts: ["raw body with deal@acme.example"] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(BUDGET_ERROR_CODE);
    expect(runner).not.toHaveBeenCalled();
  });

  it("still rejects EMPTY input on the raw path", async () => {
    noLimitWorkspace();
    const result = await embedRaw({ workspaceId: "ws_1", texts: [] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(ERROR_EMBEDDING_INPUT_REJECTED);
  });
});

describe("isEmbeddingContextOverflowMessage (single source of truth for overflow detection)", () => {
  it("matches the known overflow phrasings, case-insensitively", () => {
    expect(isEmbeddingContextOverflowMessage("the input length exceeds the context length")).toBe(true);
    expect(isEmbeddingContextOverflowMessage("Maximum context reached")).toBe(true);
    expect(isEmbeddingContextOverflowMessage("prompt is TOO LONG for this model")).toBe(true);
  });
  it("does not match a generic / unrelated failure", () => {
    expect(isEmbeddingContextOverflowMessage("connection refused")).toBe(false);
    expect(isEmbeddingContextOverflowMessage("malformed response")).toBe(false);
    expect(isEmbeddingContextOverflowMessage("")).toBe(false);
  });
});
