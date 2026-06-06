# S9 verification plan: embed-fit (no raw chunk silently dropped)

> specToProvenPR stage S9, stacked on S8. No em dashes (CLAUDE.md).

## Problem (proven on the live stack, 2026-06-05)

213 raw chunks across 57 of ~100 emails were SILENTLY DROPPED at ingest. The raw windower targets
2048 chars on a "4 chars/token" assumption, but the dev embed model `mxbai-embed-large` has a hard
512-token context. Token-dense windows (base64 tracking blobs, long URLs, no-whitespace strings) and
even slightly-long prose exceed 512 tokens, so Ollama returns
`HTTP 500 {"error":"the input length exceeds the context length"}`. The ingest raw loop treats an
embed failure as `continue` (no Chunk row, no Embedding, no FTS, gone from parent reassembly), so the
content vanishes. Empirically: prose at ~2280 chars and base64 at ~2050 chars both 500; truncating to
600 / 300 chars embeds fine. This is the single shared raw-embed loop (ingest-gmail.ts ~461), through
which ALL connectors funnel (ingest-records -> ingestGmailBrain), so one fix covers every connector.

## Scope (IN)

1. **`embedRawFitting(embedRaw, workspaceId, text)`** (new `apps/api/src/application/services/ingest/
   embed-fit.ts`): embed the chunk; on a CONTEXT-LENGTH error, retry with a progressively shorter
   PREFIX (halve down to a floor, e.g. 256 chars) until it fits; return the vector plus
   `truncatedFrom` (the original length when a prefix was used, else null). A non-context error is
   propagated WITHOUT retry (a real failure, not an overflow). The FULL `rawText` is still stored by
   the caller; only the rare oversized chunk's VECTOR is computed from a prefix (FTS + parent
   reassembly keep the complete text).
2. **Wire it into the shared raw-embed loop** (ingest-gmail.ts): replace the bare `embedRaw` call +
   `continue`-on-failure with `embedRawFitting`; warn (not drop) when truncated; persist the chunk
   with the fitted vector. A genuine non-overflow embed failure still warns + skips (unchanged).

## DEFERRED (NOT S9)
Token-aware windowing (a real tokenizer), reducing the default window size, and a production embed
model with a larger context are separate tuning knobs. S9 is the robustness backstop: never silently
drop a chunk to an embed-context overflow, model-agnostic.

## Observable proof (the SAME live re-ingest)
- **Unit:** embedRawFitting against a mock embedder that 500s with a context-length error above N
  chars and succeeds at/below N: returns a vector with `truncatedFrom` set to the original length; a
  mock that always succeeds returns `truncatedFrom: null`; a mock returning a NON-context error is
  propagated with no retry (assert call count == 1).
- **Live (the re-ingest):** wipe + re-ingest the connected Gmail. Assert ZERO
  `"exceeds the context length"` drops in the ingest log, the persisted Chunk count RISES versus the
  pre-S9 ingest (the previously-dropped chunks now land), and a previously-failing email
  (an externalId from the S7 ingest log warnings) now has a GAPLESS 0-based seq run (no holes,
  because no chunk was dropped). Spot-check one truncated chunk: its `rawText` length exceeds the
  embed budget yet a raw Embedding row exists for it.
- **No regression:** the governed-raw ingest + recall integration suites stay green; the cramps query
  (S8) still grounds.

## Gate
PROOF (0 context-length drops; chunk count up; previously-failing episode now gapless) + `/review`
zero at every severity + full suite/CI green. Open the S9 PR (stacked on S8) and STOP for human merge.
