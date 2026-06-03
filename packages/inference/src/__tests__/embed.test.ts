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
  ERROR_EMBEDDING_DIMENSION_MISMATCH,
  ERROR_EMBEDDING_INPUT_REJECTED,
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
