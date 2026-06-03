// OPTIONAL live Ollama integration test. Skipped unless a local Ollama is
// reachable at OLLAMA_BASE_URL (default http://localhost:11434). When it is
// up, it does a REAL dispatchLLMCall through the chokepoint against the
// configured OLLAMA_MODEL (default qwen3.5:latest) and asserts a non-empty
// completion comes back.
//
// @connectai/database is mocked so the budget gate reads a no-limit workspace
// (no Postgres). No em dashes (CLAUDE.md).

import { beforeAll, describe, expect, it, vi } from "vitest";

const findFirstMock = vi.fn();
vi.mock("@connectai/database", () => ({
  prisma: {
    workspace: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

import { dispatchLLMCall } from "../dispatch-llm.js";

const BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";

async function ollamaReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/api/tags`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let reachable = false;

beforeAll(async () => {
  reachable = await ollamaReachable();
  findFirstMock.mockResolvedValue({
    tokenBudget: null,
    dailySynthesisBudget: null,
  });
});

describe("live Ollama integration (skipped when Ollama is down)", () => {
  it("returns a real completion from the local model", async (ctx) => {
    if (!reachable) {
      ctx.skip();
      return;
    }
    // The catalog's Ollama modelId is resolved at module load from
    // OLLAMA_MODEL (default qwen3.5:latest); this test uses whatever was
    // resolved there.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";

    const result = await dispatchLLMCall({
      workspaceId: "ws_live",
      system: "You are a terse assistant.",
      messages: [{ role: "user", content: "Reply with exactly the word: PONG" }],
      // Reasoning models (qwen3.5) need budget for a thinking phase before
      // the final content; a tight cap can truncate to empty content.
      maxTokens: 512,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(typeof result.data.finalText).toBe("string");
      expect(result.data.finalText.length).toBeGreaterThan(0);
    }

    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
  }, 120_000);
});
