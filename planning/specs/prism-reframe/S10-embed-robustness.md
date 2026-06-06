# S10 verification plan: embed robustness (structured overflow code + token-aware windowing)

> specToProvenPR stage S10, stacked on S9. Closes the two deferred follow-ups from S9 (embed-fit). No
> em dashes (CLAUDE.md).

## Problem (the S9 deferrals)

S9 backstopped silent chunk drops by retrying a shorter prefix on embed-context overflow, but left two
gaps documented:
1. **Substring overflow detection.** `embedRawFitting` keyed on the provider's error MESSAGE text to
   decide "is this an overflow?". A provider/model wording change would silently misclassify an overflow
   as a hard failure and drop the chunk (the exact regression S9 prevents), invisibly.
2. **Char-based windowing.** The windower targeted ~2048 chars on a flat "4 chars/token" assumption. That
   is the ROOT of the 213 drops: token-DENSE content (base64 tracking blobs, long no-whitespace URLs)
   packs far more tokens per char than prose, so a 2048-char dense window blew past the embed model's
   512-token context. The backstop caught it (truncating), but the substrate lost vector fidelity on those
   chunks (the vector is over a prefix).

## Scope (IN)

1. **Structured `ERROR_EMBEDDING_CONTEXT_OVERFLOW`** (packages/inference/src/embed.ts): detect the
   overflow ONCE at the chokepoint (where the provider error is freshest) via the single
   `isEmbeddingContextOverflowMessage` helper, and return a DEDICATED code. `embedRawFitting`
   (`isContextLengthError`) now checks the stable CODE, not a message substring. A wording change is now
   a one-place fix at the chokepoint, and a drift surfaces as a rise in generic embed failures.
2. **Token-aware windowing** (packages/connections/src/connectors/raw-window.ts): `windowRawText` windows
   by an actual TOKEN count (js-tiktoken cl100k_base, a close BPE approximation of the model's WordPiece
   tokenizer), budgeted conservatively under the 512-token context (RAW_CHUNK_TOKENS = 400 + margin). This
   sizes chunks by token DENSITY, so dense content is split more than equal-length prose. The S9 backstop
   stays as the belt-and-suspenders for the rare case the approximation undercounts.

## DEFERRED (still NOT S10)
DB-level RLS policies, hard-purge / retention sweep, rawText column encryption (the last is low-value
while ANN vectors are plaintext, per database.md section 7). Not in this stage.

## Observable proof
- **Unit:** embed() maps an overflow-throwing runner to ERROR_EMBEDDING_CONTEXT_OVERFLOW and a
  non-overflow throw to the generic code; isEmbeddingContextOverflowMessage matches the known phrasings
  and not unrelated failures; embedRawFitting keys on the code (a message-only "context length" with a
  generic code is NOT treated as overflow); windowRawText splits token-DENSE content into MORE chunks than
  equal-length prose, and the integration embed-fit tests now drive the structured code.
- **Live (the re-ingest):** wipe + re-ingest the connected Gmail. The summary's `chunksTruncated` drops
  sharply versus the S9 re-ingest (214), because most chunks now fit the context; zero context-length
  DROPS (the structured-code retry still backstops any residual); the cramps query still grounds.
- **No regression:** the connections + inference + governed-raw ingest/recall suites stay green.

## Gate
PROOF (truncations down + structured code flows) + `/review` zero + full suite/CI green. Open the S10 PR
(stacked on S9) and STOP for human merge.
