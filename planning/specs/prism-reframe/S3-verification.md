# S3 verification plan (written BEFORE implementing)

> specToProvenPR stage S3 (recall layer). Stacked on S2 (feat/governed-raw-s2-ingest).
> RAW IS THE DEFAULT (founder direction): retrieval is RAW-ONLY, not a derived fallback. No em dashes.

## Posture (read first)

Governed-raw is the DEFAULT substrate (S2: the live loop writes `Chunk.rawText` + an
`embeddingSource='raw'` embedding by default; the kill-switch only disables it). So retrieval is
RAW-BASED, full stop:
- The dense + lexical legs query `Chunk.rawText` and the `embeddingSource='raw'` embeddings.
- The derived layer (`derivedText`, BrainFact, Summary) is loop ENRICHMENT, NOT a retrieval source,
  and is NOT a fallback in hybrid-search.
- Zero users => no legacy-derived corpus to preserve; a clean re-ingest produces raw. (If a deployment
  ever ran with the kill-switch on, those episodes are derived-only and simply are not in the raw
  index; that is acceptable and not a fallback path to build.)

## Scope (IN)

1. **Raw-only hybrid-search** (`apps/api/src/application/services/retrieval/hybrid-search.ts`):
   - Lexical leg: FTS over `Chunk.rawText`, using the byte-exact S1 GIN expression
     `to_tsvector('english', coalesce("rawText", ''))` (EXPLAIN-assert Bitmap Index Scan, no seq scan).
   - Dense leg: ANN over embeddings WHERE `embeddingSource = 'raw'` (the S2 discriminator), JOIN to
     Chunk by chunkId. Keep RRF (k=60), the dense-distance ceiling, hand-scoped `workspaceId` in BOTH
     legs ($extends does not cover $queryRaw).
   - Return raw chunk text as the passage; citation = chunk id + breadcrumb.
   - (No derivedText leg, no coalesce-to-derived. Derived is not a retrieval source.)
2. **ACT-R re-rank** (new `apps/api/.../retrieval/actr-rerank.ts`): re-rank fused candidates by
   `0.7*sim + 0.3*sigma(B+S)`, B = ln(sum t^-d) over `lastAccessedAt`/`accessCount` (S1 columns; t =
   age). Write back `accessCount` (+`lastAccessedAt`) on retrieved chunks. Decay `d` + the blend are
   named, documented, configurable constants.
3. **Spreading activation** (new `apps/api/.../retrieval/spreading-activation.ts`) - SECURITY-CRITICAL:
   from the fused candidates' episodes, expand over the activity graph to pull in linked raw chunks:
   `EpisodeParticipant` (person<->episode) + the `participantEntityId`->`DerivedEntity`->`EntityEdge`
   bridge. Recursive CTE (or bounded iterative): fan dampening `1/ln(fan+e)`, lateral inhibition keep
   top-7, edge `weight` as conductance, hop limit (default 2), fan-out bounded (DoS).
   *** `"workspaceId" = ${workspaceId}` scoped at EVERY hop / every recursive term, parameterized via
   $queryRaw tagged templates (never string-concat). A cross-tenant test is REQUIRED. ***
4. **Router** (`apps/api/.../query/router.ts`): compose from the re-ranked + graph-enriched RAW
   context; citations = chunk id + breadcrumb. KEEP the deterministic faithfulness gate +
   honest-decline unchanged.

## DEFERRED (NOT in S3)
- Encryption-at-rest infra (the prod-deploy precondition; raw is written by default now, so this is
  the real go-live gate). The "not indexed yet" / streaming reply-state UX (UI stage). CLUSTER
  consolidation (cut). EpisodeRaw removal, full async synthesis (deferred from S2).

## Observable proof (running app + signal)

- **Raw-only retrieval:** seed a governed episode (Chunk.rawText holds a raw-only line,
  `embeddingSource='raw'`); a query keyed to the raw-only content returns that chunk via BOTH the FTS
  leg (EXPLAIN shows the rawText GIN index) and the dense leg (embeddingSource='raw'). A pure-derived
  chunk (embeddingSource='derived', no rawText) is NOT returned by either leg (proves derived is not a
  retrieval source).
- **ACT-R:** two raw chunks near-equal similarity, different recency/frequency; the recent/frequent
  one ranks higher after re-rank than a pure-similarity baseline; `accessCount` write-back increments.
- **Spreading activation:** a raw chunk ranked BELOW the hybrid cutoff but linked (EpisodeParticipant/
  EntityEdge) to a top candidate is pulled into the set; an unlinked equally-buried chunk is NOT.
- **Cross-tenant (CRITICAL):** workspaces A and B with edges sharing an entity-like key; the CTE for A
  returns NO B row, proving every hop is scoped. Must fail if any hop is unscoped.
- **Router:** a query yields a grounded answer citing a raw chunk; the faithfulness gate still
  declines on a fabricated citation (negative control).
- **No regression:** existing hybrid-search + router tests adapt to raw-only and stay green; the
  founder-loop mock e2e stays green.

## Gate to advance to S4

PROOF above in a running DB + `/review` zero at every severity + full suite/CI green. Then open the
S3 stage PR (base feat/governed-raw-s2-ingest, stacked) and STOP for human merge into the epic.
