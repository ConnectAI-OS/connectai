// S9 embed-fit: unit tests for the retry-with-truncation backstop. No DB, no Ollama.
import { describe, expect, it, vi } from "vitest";
import { ok, err } from "@connectai/result";
import { ERROR_EMBEDDING_CONTEXT_OVERFLOW } from "@connectai/inference";
import {
  embedRawFitting,
  isContextLengthError,
  EMBED_FIT_MIN_CHARS,
} from "../../src/application/services/ingest/embed-fit.js";

const DIM = 1024;
const vec = () => Array.from({ length: DIM }, () => 0.1);

/** A mock embedder that returns the structured context-overflow code when the input exceeds `limit`
 * chars (mirroring what the real embed() chokepoint now emits via ERROR_EMBEDDING_CONTEXT_OVERFLOW). */
function embedderWithLimit(limit: number) {
  return vi.fn(async (input: { workspaceId: string; texts: readonly string[] }) => {
    const text = input.texts[0] ?? "";
    if (text.length > limit) {
      return err({
        code: ERROR_EMBEDDING_CONTEXT_OVERFLOW,
        message: "embedding input exceeded the model context window",
        statusHint: 502,
      });
    }
    return ok({ vectors: [vec()], model: "mxbai-embed-large", dimensions: DIM });
  });
}

describe("isContextLengthError", () => {
  it("keys on the structured overflow code, not the message text", () => {
    expect(isContextLengthError({ code: ERROR_EMBEDDING_CONTEXT_OVERFLOW })).toBe(true);
    // A generic embed failure (even one whose MESSAGE mentions context) is NOT an overflow: detection
    // is centralized at the chokepoint, so downstream only trusts the code.
    expect(isContextLengthError({ code: "EMBEDDING_INFERENCE_FAILED", message: "exceeds the context length" })).toBe(false);
    expect(isContextLengthError({ code: "EMBEDDING_BUDGET_EXCEEDED" })).toBe(false);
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
