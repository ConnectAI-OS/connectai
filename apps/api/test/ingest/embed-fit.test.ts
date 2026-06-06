// S9 embed-fit: unit tests for the retry-with-truncation backstop. No DB, no Ollama.
import { describe, expect, it, vi } from "vitest";
import { ok, err } from "@connectai/result";
import {
  embedRawFitting,
  isContextLengthError,
  EMBED_FIT_MIN_CHARS,
} from "../../src/application/services/ingest/embed-fit.js";

const DIM = 1024;
const vec = () => Array.from({ length: DIM }, () => 0.1);

/** A mock embedder that 500s with a context-length error when the input exceeds `limit` chars. */
function embedderWithLimit(limit: number) {
  return vi.fn(async (input: { workspaceId: string; texts: readonly string[] }) => {
    const text = input.texts[0] ?? "";
    if (text.length > limit) {
      return err({
        code: "EMBEDDING_INFERENCE_FAILED",
        message: 'embedding call failed: Ollama /api/embeddings returned HTTP 500: {"error":"the input length exceeds the context length"}',
        statusHint: 502,
      });
    }
    return ok({ vectors: [vec()], model: "mxbai-embed-large", dimensions: DIM });
  });
}

describe("isContextLengthError", () => {
  it("matches the Ollama overflow message and not a generic failure", () => {
    expect(isContextLengthError({ code: "X", message: "the input length exceeds the context length" })).toBe(true);
    expect(isContextLengthError({ code: "X", message: "maximum context reached" })).toBe(true);
    expect(isContextLengthError({ code: "X", message: "connection refused" })).toBe(false);
    expect(isContextLengthError({ code: "X" })).toBe(false);
  });
});

describe("embedRawFitting", () => {
  it("embeds full text in one call when it fits (no truncation)", async () => {
    const embed = embedderWithLimit(10_000);
    const res = await embedRawFitting(embed, "ws", "short enough body");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.truncatedFrom).toBeNull();
    expect(res.data.embeddedChars).toBe("short enough body".length);
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("shrinks the prefix until it fits and reports truncatedFrom (the original length)", async () => {
    const embed = embedderWithLimit(1000); // fails > 1000 chars
    const text = "x".repeat(2048);
    const res = await embedRawFitting(embed, "ws", text);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // 2048 -> 1024 (still > 1000, fails) -> 512 (fits).
    expect(res.data.truncatedFrom).toBe(2048);
    expect(res.data.embeddedChars).toBe(512);
    expect(res.data.vector).toHaveLength(DIM);
    expect(embed).toHaveBeenCalledTimes(3);
  });

  it("propagates a NON-overflow error without any retry", async () => {
    const embed = vi.fn(async () =>
      err({ code: "EMBEDDING_BUDGET_EXCEEDED", message: "daily synthesis budget exceeded", statusHint: 429 }),
    );
    const res = await embedRawFitting(embed, "ws", "x".repeat(2048));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("EMBEDDING_BUDGET_EXCEEDED");
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("gives up at the floor when even the minimum prefix overflows (no infinite loop)", async () => {
    const embed = embedderWithLimit(0); // everything overflows
    const res = await embedRawFitting(embed, "ws", "x".repeat(4096));
    expect(res.ok).toBe(false);
    // Last attempt is at the floor.
    const lastCallText = embed.mock.calls.at(-1)![0].texts[0] as string;
    expect(lastCallText.length).toBe(EMBED_FIT_MIN_CHARS);
  });
});
