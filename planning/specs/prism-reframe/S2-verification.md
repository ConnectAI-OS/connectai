# S2 verification plan (written BEFORE implementing)

> specToProvenPR stage S2 (ingest / connector-seam). Stacked on S1 (feat/governed-raw-s1).
> This is the first stage that WRITES durable raw. No em dashes.

## Scope (tight, provable; the dominant-cost connector boundary)

IN:
1. `packages/connectors-core/src/types.ts`: extend `LakeRecord` with a governed raw payload
   `rawChunks?: RawChunkRef[]` (each: `text` raw, `seq`, optional offsets). Update the PRIVACY header:
   raw now crosses the seam ONLY in `rawChunks`; every other field stays derived/handle-only.
2. Gmail connector `read()` (`packages/connections/src/connectors/gmail-connector.ts` + its synthesizer
   site): emit `rawChunks` (the raw thread text it already has in-process, the body it currently
   synthesize-and-discards), alongside `derived`. Token-window in the connector or pass raw text for
   ingest to window.
3. Ingest: thread `rawChunks` through `EpisodeToPersist` (`ingest-gmail.ts`) and
   `persistChunk` (`brain-sinks.ts`) so `Chunk.rawText` is populated, in the existing per-episode
   transaction. Embed over raw via a new `embedRaw()` path.
4. `packages/inference/src/embed.ts`: add a `raw: true` / `embedRaw()` branch that SKIPS the PII
   email-reject for raw chunk text. KEEP the dimension fail-closed assertion, the budget gate, and the
   audit hooks. The global guard stays on the query + derived paths.
5. `apps/api/.../ingest/chunk-synthesize.ts`: add a raw-chunk windowing path that does NOT stripEmails;
   leave the derived path's stripping intact.
6. `packages/connector-factory/src/privacy-lint.ts`: NARROW (do not disable). Raw text is allowed ONLY
   in the `rawChunks` field; the lint stays red on raw in any other LakeRecord field.
7. `apps/api/test/privacy/durable-write-assertion.ts`: rework for governed-raw. Raw is now allowed in
   `Chunk.rawText`; the gate still FAILS if raw leaks into derived/breadcrumb/participant columns, if a
   row escapes its workspace (cross-tenant), or if a name/address/per-message-id appears in a non-raw
   field. Keep the surviving-EpisodeRaw check.

DEFERRED (documented, NOT in S2):
- Move synthesis fully async off the hot path (S2 keeps synthesis synchronous and adds raw
  ADDITIVELY; the async optimization is a follow-up, tracked).
- Remove `EpisodeRaw` + `withEpisodeRawBuffer` (kept as the transient synth buffer for now; removal is
  a later cleanup, the gate still asserts it does not survive).
- Encryption-at-rest infra (the key-separated encrypted zone): a PROD-DEPLOY precondition / GA gate,
  documented in the PR, not blocking the dev code path. The first PROD durable-raw write must be gated
  on it.
- Other connectors (Calendar, browser-agent): Gmail first; the seam they share lands the pattern.
- Wiring raw into the PRODUCTION hybrid-search / router (that is S3).
- **S3 derivedText dedup-by-episodeId (required).** S2 sets the same episode-level derived summary on
  EVERY raw chunk of an episode (additive enrichment, so a derived summary sits alongside each raw
  chunk). That duplication is intentional for S2 but inflates the episode's derived representation
  N-fold in any ranking over `derivedText`. S3 retrieval MUST dedupe by `episodeId` when ranking over
  `derivedText` so one episode does not receive N-fold weight (the raw-vector leg, tagged
  `embeddingSource = 'raw'`, is per-chunk and does not need this; the dedup is specifically for the
  derived-text leg). See the NOTE at the persistChunk site in `ingest-gmail.ts`.
- **Embedding-source discriminator (landed in S2, consumed in S3).** Raw and derived vectors share one
  HNSW index, so `Embedding.embeddingSource` ("raw" / "derived", default "derived") was added so they
  are distinguishable. S2 only makes the column exist and writes it correctly (raw path writes "raw",
  derived path writes "derived"); S3 filters `WHERE "embeddingSource" = 'raw'` in hybrid-search.
- **Hard-purge endpoint (deferred) deletion ordering.** The deferred right-to-delete / hard-purge
  endpoint (database.md section 3) must delete a purged chunk's `Embedding` rows (the inversion-surface
  raw vectors) BEFORE the `Chunk` rows: the `Embedding.chunkId` FK is `ON DELETE RESTRICT`, so a bare
  Chunk delete with a surviving Embedding fails. Reuse the embeddings-then-chunks ordering already in
  `clearEpisodeChunks` (apps/api .../ingest/brain-sinks.ts). This is also noted at the raw write site.

## Observable proof (running app + the signal)

- **Raw is durably stored:** ingest a Gmail episode whose raw body contains a fact NOT present in the
  derived summary (a planted sentiment/detail line). After ingest, `Chunk.rawText` for that episode
  contains the planted line, and a matching `Embedding` row exists (over raw). Independent cross-check:
  a hand `psql` SELECT of `rawText` shows the planted content.
- **Raw is retrievable (S2-level, direct):** a direct FTS query (`to_tsvector('english',
  coalesce("rawText",'')) @@ plainto_tsquery(...)`) and a vector ANN query over the raw embedding both
  return that chunk for a query keyed to the raw-only content, where the SAME query over `derivedText`
  returns nothing. (Full router-grounded answer is S3.)
- **Privacy controls hold (narrowed, not disabled):** the privacy-lint passes a LakeRecord carrying raw
  in `rawChunks` and STILL rejects raw planted in `derived`. The reworked durable-write-assertion passes
  a governed-raw ingest and STILL fails when a name/address is planted in a non-raw column or a row is
  cross-tenant. Both proven with negative controls.
- **No regression:** founder-loop mock e2e green; full suite green.

## Gate to advance to S3

PROOF above observed in a running DB + `/review` zero at every severity + full suite/CI green. Then
open the S2 stage PR (base feat/governed-raw-s1, stacked) and STOP for human merge into the epic.
