// Ollama-path tests for the F3 chokepoint. Two layers:
//   1. resolveDefaultModel() honors COBRAIN_INFERENCE_PROVIDER.
//   2. The Ollama runner maps the /api/chat response shape correctly and
//      maps a connection failure to a clear unreachable error. We drive
//      this through the real dispatchLLMCall with global.fetch mocked, so
//      the production runner-dispatch (route-by-provider) is exercised end
//      to end with no network.
//
// @connectai/database is mocked so the budget gate reads a fake no-limit
// workspace row (no Postgres). No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findFirstMock = vi.fn();
vi.mock("@connectai/database", () => ({
  prisma: {
    workspace: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
  },
}));

import { dispatchLLMCall, ERROR_LLM_PROVIDER_UNREACHABLE } from "../dispatch-llm.js";
import {
  resolveDefaultModel,
  DEFAULT_MODEL,
  OLLAMA_LOCAL_MODEL,
} from "../models.js";

function noLimitWorkspace() {
  findFirstMock.mockResolvedValue({ tokenBudget: null, dailySynthesisBudget: null });
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  findFirstMock.mockReset();
  delete process.env["COBRAIN_LLM_MOCK_SEED"];
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
});

describe("resolveDefaultModel()", () => {
  it("returns the Ollama entry when COBRAIN_INFERENCE_PROVIDER=ollama", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    expect(resolveDefaultModel()).toBe(OLLAMA_LOCAL_MODEL);
    expect(resolveDefaultModel().provider).toBe("OLLAMA");
  });

  it("returns the gateway DEFAULT_MODEL otherwise", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "gateway";
    expect(resolveDefaultModel()).toBe(DEFAULT_MODEL);
    expect(resolveDefaultModel().provider).toBe("GATEWAY");
    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
    expect(resolveDefaultModel()).toBe(DEFAULT_MODEL);
  });
});

describe("ollamaRunner via dispatchLLMCall", () => {
  it("POSTs /api/chat and maps { message.content, done_reason } correctly", async () => {
    noLimitWorkspace();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          message: { role: "assistant", content: "PONG" },
          done_reason: "stop",
          done: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "You are a terse assistant.",
      messages: [{ role: "user", content: "Reply with exactly the word: PONG" }],
      maxTokens: 64,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.finalText).toBe("PONG");
      expect(result.data.finishReason).toBe("stop");
    }

    // The runner hit /api/chat with the system + user messages and the
    // num_predict option derived from maxTokens.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/api\/chat$/);
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.stream).toBe(false);
    expect(body.options.num_predict).toBe(64);
    expect(body.messages[0]).toEqual({
      role: "system",
      content: "You are a terse assistant.",
    });
    expect(body.messages[1]).toEqual({
      role: "user",
      content: "Reply with exactly the word: PONG",
    });
  });

  it("defaults finishReason to 'stop' when done_reason is absent", async () => {
    noLimitWorkspace();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: { content: "hi" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.finalText).toBe("hi");
      expect(result.data.finishReason).toBe("stop");
    }
  });

  it("sends think:false by default (reasoning models answer into content)", async () => {
    noLimitWorkspace();
    delete process.env["OLLAMA_THINK"];
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: "clean answer" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.think).toBe(false);
  });

  it("CON-97: omits temperature by default (Ollama keeps its own default)", async () => {
    noLimitWorkspace();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: "x" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await dispatchLLMCall({ workspaceId: "ws_1", system: "s", messages: [{ role: "user", content: "q" }] });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.options.temperature).toBeUndefined();
  });

  it("CON-97: passes temperature into options.temperature when set (deterministic compose)", async () => {
    noLimitWorkspace();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: "x" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
      temperature: 0,
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.options.temperature).toBe(0);
  });

  it("honors OLLAMA_THINK=1 by sending think:true", async () => {
    noLimitWorkspace();
    process.env["OLLAMA_THINK"] = "1";
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: { content: "x" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.think).toBe(true);
    delete process.env["OLLAMA_THINK"];
  });

  it("does NOT return bare thinking as the answer: empty content is an error", async () => {
    noLimitWorkspace();
    // Only a chain-of-thought scratchpad, no content. The runner must NOT
    // surface the scratchpad as the answer; it surfaces an inference error.
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          message: { content: "", thinking: "Thinking Process: hmm..." },
          done_reason: "stop",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).not.toContain("Thinking Process");
      expect(result.error.message).toMatch(/empty content/i);
    }
  });

  it("maps a connection failure to ERROR_LLM_PROVIDER_UNREACHABLE", async () => {
    noLimitWorkspace();
    globalThis.fetch = (async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), {
        code: "ECONNREFUSED",
      });
    }) as unknown as typeof fetch;

    const result = await dispatchLLMCall({
      workspaceId: "ws_1",
      system: "s",
      messages: [{ role: "user", content: "q" }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(ERROR_LLM_PROVIDER_UNREACHABLE);
      expect(result.error.message).toContain("ollama serve");
    }
  });
});
