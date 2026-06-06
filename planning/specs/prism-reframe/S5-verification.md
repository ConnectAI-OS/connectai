# S5 verification plan (written BEFORE implementing)

> specToProvenPR stage S5 (connector raw-emit rollout). Stacked on S4 (feat/governed-raw-s4-loop).
> Replicates Gmail's proven S2 rawChunks pattern across the other connectors so EVERY source is
> queryable under S3's raw-only retrieval. No em dashes.

## Why

S2 made ONLY Gmail emit durable raw (rawChunks -> Chunk.rawText). S3 retrieval is RAW-ONLY
(embeddingSource='raw'). So today Calendar, Slack, Notion, Granola are NOT queryable (they
synthesize-and-discard their raw). This stage closes "query across all your tools": each connector
emits its raw on the LakeRecord exactly like Gmail does, so it lands durable and becomes retrievable.

## Scope (IN)

1. **Shared the windowing helper.** Move `windowRawText` (currently exported from gmail-connector.ts)
   to a shared module (e.g. packages/connections/src/connectors/raw-window.ts or connectors-core), so
   every connector uses ONE windower (no cross-connector import from gmail). Gmail keeps using it.
2. **Each connector emits rawChunks** following gmail-connector's exact pattern, from the raw it
   ALREADY holds in-process (today discarded):
   - **Calendar** (`calendar-connector.ts`): the event title + description (the raw fields it feeds the
     synthesizer, then discards).
   - **Slack** (`slack-connector.ts`): the thread `rawText` (joined message bodies).
   - **Notion** (`notion-connector.ts`): the page `rawText` (block tree + title + property text).
   - **Granola** (`granola-connector.ts`): the note `rawText` (diarized transcript turns + summary).
   Emit `rawChunks: windowRawText(rawText)` on the LakeRecord (omit the field when empty, like Gmail).
3. **Privacy unchanged, just applied:** raw lands ONLY in `rawChunks`; derived / breadcrumb /
   participants / participantsHash stay derived-or-opaque. The privacy-lint (S2, narrowed) and the
   durable-write-assertion (S2, governed-raw) already permit raw-in-rawChunks and still reject raw
   anywhere else. Update each connector's contract + privacy test the same way gmail-connector.test.ts
   was (assert rawChunks carries the raw; assert raw is NOT in derived/other fields).
4. Update the "SYNTHESIZE-AND-DISCARD" / "DISCARDS the raw" headers on each converted connector, and
   the gmail-connector.ts "only Gmail emits rawChunks in S2" note, to reflect all connectors now emit.

## DEFERRED (NOT in S5)
- Encryption-at-rest (prod gate). Browser-agent / future connectors. The frontend citation
  source-label + date enrichment (a separate small frontend stage). Ingest backfill-to-depth (ops).

## Observable proof (running app + signal)

- **Per connector becomes queryable:** for EACH of Calendar, Slack, Notion, Granola, ingest an episode
  whose raw body contains a fact NOT in the derived summary (a planted line). After ingest:
  `Chunk.rawText` for that episode contains the planted line, an `embeddingSource='raw'` embedding
  exists, and S3 hybrid-search returns it for a query keyed to the raw-only content (where it returned
  NOTHING before this stage). Use the existing governed-raw recall / connector test patterns.
- **Cross-source fusion:** a single query (no source filter) returns raw chunks from Gmail AND at least
  one other provider, fused. The thing the product claim needs.
- **Privacy holds:** each connector's LakeRecord carries raw ONLY in rawChunks; the privacy-lint passes
  raw-in-rawChunks and STILL fails raw planted in derived (negative control per connector); the
  durable-write-assertion stays green over an ingest of each source.
- **No regression:** the existing connector contract tests, the founder-loop mock e2e, and the full
  suite stay green.

## Gate

PROOF above in a running DB + `/review` zero at every severity + full suite/CI green. Then open the S5
stage PR (base feat/governed-raw-s4-loop, stacked) and STOP for human merge into the epic.
