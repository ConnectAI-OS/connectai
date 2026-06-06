# S7 + S8 verification plan: parent retrieval (written BEFORE implementing)

> specToProvenPR stages S7 (Chunk.seq column + populate) and S8 (parent-retrieval recall),
> stacked on S6. No em dashes (CLAUDE.md).

## Problem (proven on the live stack, 2026-06-05)

A clean-substrate query ("What did the cramps email say about where the cramp starts in the
body?") DECLINES no-grounding even though the answer is in the mailbox. Root cause traced
through the live pipeline:

- Dense retrieval is PERFECT: the 4 cramp chunks rank #1-#4 of 722 by cosine sim (0.684,
  0.676, 0.647, 0.588). The answer-bearing chunk is `cmq1hm5wi`: "...starts in my left
  forearm." When you experience these full-body, all-over cramps...".
- The lexical (FTS) leg matches 0 chunks: `plainto_tsquery` AND-joins every question term, so
  no chunk contains all of {cramp, email, say, start, body}. (Defect, but not the decline cause.)
- THE KILLER: `hybridSearch`'s per-episode dedupe (hybrid-search.ts ~286-307) caps each
  episode at exactly ONE chunk. All 4 cramp chunks share one episodeId (one email), so dedupe
  keeps the single highest-sim sibling (a VAGUE "Cramps may be one of the keys..." passage) and
  DISCARDS the "left forearm" chunk. Compose then sees 1 vague cramp chunk + 7 unrelated noise
  chunks, cannot find where the cramp starts, and correctly declines. The decline is honest; the
  evidence was gutted one step upstream.

Fix shape: "search small, answer big" (parent retrieval). Match on precise chunks, but once an
episode is selected as relevant, hand the writer the reassembled parent (the whole email, in
order), not one arbitrary fragment.

## Data model fact (confirmed)

The parent link already exists: `Chunk.episodeId` -> `Episode` (one Episode = one email/thread),
and every Chunk + Episode carries a `breadcrumb {provider, externalId, permalink}`. The shared
windower `windowRawText` (raw-window.ts) and the ingest `windowRawChunks` (chunk-synthesize.ts)
already compute a 0-based `seq` per chunk; `RawChunkRef.seq` exists in the connector contract.
The ONLY gaps: (1) no `seq` column on Chunk, (2) `persistChunk` does not write it. No per-connector
change is needed; the ordering is produced centrally already.

## S7: Chunk.seq column + populate

### Scope (IN)
1. **Schema** (schema.prisma Chunk): add `seq Int @default(0)` and `@@index([episodeId, seq])`.
   `@default(0)` keeps existing raw-SQL fixtures compiling; the real value is set on the ingest
   path. Additive, back-compatible migration (mirrors the embeddingSource migration pattern).
2. **Sink** (brain-sinks.ts persistChunk + ingest-gmail.ts ChunkWithEmbedding type): add a
   required `seq: number` to the persisted-chunk shape and write it in `prisma.chunk.create`.
   Required in TS = loud failure at the one seam if a future path forgets it.
3. **Ingest wiring** (ingest-gmail.ts): raw path passes `seq: rawChunk.seq` (line ~470); legacy
   derived path passes `seq: ordinal` (the existing loop index, line ~514).

### Observable proof (live re-ingest)
- Re-ingest the connected Gmail. For the cramps episode, `SELECT seq, left(rawText,40) FROM
  "Chunk" WHERE episodeId=... ORDER BY seq` returns contiguous `seq` 0..N-1 in document order,
  and the concatenation of `rawText` by `seq` contains "left forearm".
- Independent cross-check: for every episode, `count(*) == max(seq)+1` and `seq` is a gapless
  0-based run (no duplicate/missing seq within an episode).
- Unit/integration: a persistChunk integration test asserts the stored `seq`; the existing
  governed-raw ingest/recall integration tests stay green (fixtures default seq=0 where order
  is irrelevant, or set explicit seq where a test asserts order).

## S8: parent-retrieval recall

### Scope (IN)
1. **Parent expansion** (new retrieval step, recall.ts / a helper): after the existing
   rank + dedupe-to-one-per-episode produces the top episodes, fetch each selected episode's
   sibling chunks ordered by `seq` and reassemble a bounded parent window CENTERED on the
   matched chunk: include the whole episode when it is small (<= PARENT_MAX_CHUNKS, e.g. 8, and
   <= PARENT_MAX_CHARS, e.g. 6000), else a seq-contiguous window around the hit. One citation
   per episode: `statement` = reassembled parent text, `id` = the matched chunk's id (anchor),
   `breadcrumb` = the episode breadcrumb. The faithfulness gate is UNCHANGED (the anchor id is in
   the returned set; the writer echoes one short anchor per email, not many long cuids).
2. **Lexical leg fix** (hybrid-search.ts): switch `plainto_tsquery` -> `websearch_to_tsquery`
   (OR-friendly + phrase support) in BOTH the match and the ts_rank ordering, so keyword recall
   actually fires and RRF can reward dense+lexical agreement. (Surfaced by the same test; small,
   in-scope, and the dedupe fix alone would leave keyword lookups silently broken.)

### Observable proof (the SAME live test, re-run)
- The cramps query returns `declined: false` with a grounded answer naming where the cramp
  starts ("left forearm" / forearm) and a citation whose breadcrumb points at the cramps email.
- "Who emails me the most?" (structured_query) still answers (no regression).
- An off-topic query with no connected content still DECLINES no-grounding (the dense ceiling +
  honest decline still hold; parent expansion never fabricates an episode).
- A keyword-only probe (an exact token shared by exactly one email, absent from the NL phrasing
  elsewhere) now returns that email via the fixed lexical leg.
- No regression: the S3 recall/hybrid integration tests + the governed-raw suite stay green
  (the per-episode RANK dedupe is preserved; only post-rank expansion is added).

### Cap rationale (no silent truncation)
PARENT_MAX_CHUNKS / PARENT_MAX_CHARS bound the reassembled parent so a giant newsletter cannot
flood the compose evidence. When a window is truncated, the citation still anchors the matched
chunk and the breadcrumb links the full source; the truncation is windowed around the hit (the
relevant neighborhood), never a blind head-cut.

## Gate (each stage)
PROOF (S7: seq populated + ordered; S8: cramps grounds) + `/review` zero at every severity +
full suite/CI green. Open each PR stacked (S7 on S6, S8 on S7) and STOP for human merge.
