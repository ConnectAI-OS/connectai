// GOVERNED-RAW embed-fit (S9, S9-embed-fit.md). A robustness backstop so a raw chunk is NEVER
// silently dropped because it overflows the embedding model's context window.
//
// The raw windower targets ~2048 chars on a "4 chars/token" assumption, but token-dense windows
// (base64 blobs, long URLs, no-whitespace strings) and even slightly-long prose can exceed the dev
// model's 512-token context. Ollama then returns HTTP 500 "the input length exceeds the context
// length" and the ingest loop's drop-on-failure discards the content entirely (no row, no vector, no
// FTS, gone from parent reassembly). embedRawFitting retries with a progressively shorter PREFIX
// until it fits; the caller still stores the FULL rawText, so only the rare oversized chunk's VECTOR
// is computed from a prefix (FTS + parent reassembly keep the complete text). A NON-overflow embed
// error is propagated WITHOUT retry (a real failure, not a length problem).
//
// No em dashes (CLAUDE.md).

import { ok, err, type AppResult } from "@connectai/result";
import type { IngestEmbedRaw } from "./ingest-gmail.js";

/** The smallest prefix we will try before giving up (a chunk that cannot embed even this short is a
 * genuine model/infra failure, not a windowing overflow). */
export const EMBED_FIT_MIN_CHARS = 256;

export interface EmbedFitResult {
  /** The embedding vector (over the full text, or over a fitted prefix when the full text overflowed). */
  readonly vector: number[];
  /** The model id the provider reported. */
  readonly model: string;
  /** The ORIGINAL char length when a shorter prefix had to be embedded, else null (no truncation). */
  readonly truncatedFrom: number | null;
  /** The char length actually embedded. */
  readonly embeddedChars: number;
}

/** A context-window overflow is identified by the provider message (the error CODE is the generic
 * EMBEDDING_INFERENCE_FAILED for all embed failures, so we key on the message substring).
 *
 * RESIDUAL RISK (accepted, tracked): substring matching is brittle across provider/model wording
 * changes. A future provider whose overflow message uses different words would be misclassified as a
 * non-overflow failure and the chunk dropped (the very regression S9 prevents), silently. The proper
 * fix is a STRUCTURED overflow error code from the embed chokepoint (so detection is not string-based);
 * until then, an alert on a sustained rise in non-truncation embedRaw failures during ingest surfaces a
 * wording drift as a metric. The DEFERRED token-aware windowing (S9-embed-fit.md) also removes the
 * reliance on this path. Acceptable for the current Ollama dev model. */
export function isContextLengthError(error: { code: string; message?: string }): boolean {
  const m = `${error.message ?? ""}`.toLowerCase();
  return (
    m.includes("context length") ||
    m.includes("input length") ||
    m.includes("exceeds the context") ||
    m.includes("maximum context")
  );
}

/**
 * Embed `text` over RAW, shrinking the embed INPUT (a leading prefix) on a context-length overflow
 * until it fits or the floor is reached. Returns the vector plus `truncatedFrom` (the original length
 * when a prefix was used). A non-overflow error, or an overflow that persists at the floor, is
 * returned as an error (the caller then warns + skips exactly as before). The provider budget gate +
 * audit run on every attempt (truncation is rare, so the extra attempts are negligible).
 */
export async function embedRawFitting(
  embedRaw: IngestEmbedRaw,
  workspaceId: string,
  text: string,
  opts: { minChars?: number } = {},
): Promise<AppResult<EmbedFitResult>> {
  const minChars = opts.minChars ?? EMBED_FIT_MIN_CHARS;
  let budget = text.length;
  for (;;) {
    const input = budget >= text.length ? text : text.slice(0, budget);
    const res = await embedRaw({ workspaceId, texts: [input] });
    if (res.ok) {
      const vector = res.data.vectors[0];
      if (!vector) {
        return err({
          code: "EMBED_FIT_NO_VECTOR",
          message: "embedRaw returned no vector",
          statusHint: 502,
        });
      }
      return ok({
        vector,
        model: res.data.model,
        truncatedFrom: input.length < text.length ? text.length : null,
        embeddedChars: input.length,
      });
    }
    // A real (non-overflow) failure, or we have already shrunk to the floor: give up.
    if (!isContextLengthError(res.error) || input.length <= minChars) {
      return err(res.error);
    }
    budget = Math.max(minChars, Math.floor(budget / 2));
  }
}
