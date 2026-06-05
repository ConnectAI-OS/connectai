# Governed-Raw Recall: Implementation Plan (rev 2)

> Status: implementation blueprint for `REFACTOR_PLAN_v3.md` (governed-raw default + prism
> recall algorithms). REV 2 (2026-06-05): folds in the `/autoplan` consolidated review
> (`~/.agentic-workflow/joi-fairshare-cobrain-os/plans/prism-reframe/consolidated-review.md`)
> AND reconciles against what just landed on main (#95 activity-graph EpisodeParticipant, #72
> connector episode kinds). Rev 1's seam map was wrong in four ways the code review caught;
> this rev corrects them. No em dashes (CLAUDE.md). Posture authority: `.claude/rules/database.md`.

## 0. What we are building, in one paragraph

Flip the durable substrate from derived-only to governed-raw: store chunked raw provider content
durably (encrypted at rest, key-separated zone, per-workspace), embed and FTS over the raw, and
run a recall-quality layer (ACT-R recency re-rank + spreading activation over the activity graph)
on top of the existing hybrid-search + router. The derived brain (BrainFact, Summary,
DerivedEntity, EntityEdge) stays as additive enrichment. The learning loop is unchanged and now
sits on a genuinely queryable substrate.

## 0.1 What changed since rev 1 (read this first)

- **The seam is the CONNECTOR BOUNDARY, not `chunk-synthesize.ts`.** Raw never reaches
  `chunk-synthesize.ts`: synthesis (raw to derived) happens INSIDE each connector's `read()` via
  an injected synthesizer (`gmail-synthesize.ts` etc). `LakeRecord` (`connectors-core/src/types.ts`)
  carries `derived` + breadcrumb + `participantsHash` + `participants` ONLY, and forbids raw by
  contract. `chunk-synthesize.ts` takes a param literally named `derived`. To store durable raw we
  add a governed raw-carrying field to `LakeRecord` and thread it through the connector boundary.
- **There is a proven in-tree pattern for exactly this.** #95 added `participants: ParticipantRef[]`
  to `LakeRecord` as a NEW privacy-governed field (opaque handles only) and EXTENDED the durable-write
  privacy gate to scan it. We follow that pattern for `rawText`: extend the contract + extend the
  gate. We do NOT disable the privacy lint or the gate.
- **`EpisodeParticipant` is the activity graph and it is already populated.** #95 landed an
  opaque-handle, role-tagged, owner-aware per-person edge (`schema.prisma model EpisodeParticipant`)
  with a `participantEntityId` future-link to `DerivedEntity`. Spreading-activation recall traverses
  THIS (person to episode bipartite, plus the entity bridge), which is richer and connector-agnostic,
  not just `EntityEdge`.
- **`EpisodeRaw` stores no raw body** (`objectRef` is a lifecycle marker). Removing it frees nothing;
  durable raw is net-new from the connector boundary down.
- **`EntityEdge` is a real from/to edge model**, populated by `entity-resolve.ts`, read one-hop by
  `get-entity.ts`. S1 work is additive (`weight`, `lastReinforcedAt`), not "promote a stub."
- **Encryption-at-rest is a PRECONDITION of the first durable-raw write, not a parallel pre-GA track.**
- **The two guard relaxations are scoped to a raw-only path, never global** (both also fire on the
  query / derived-enrichment paths).
- **S5 (consolidation) is cut** (no users to need a long horizon yet).

## 1. The seams (every place the OLD posture is enforced in code)

The real edits, grounded in current main:

1. **Connector contract: `packages/connectors-core/src/types.ts` (`LakeRecord`, `ParticipantRef`).**
   Add a governed raw payload to `LakeRecord` (e.g. `rawChunks?: RawChunkRef[]` carrying token-windowed
   raw text + offsets), mirroring how `participants` was added in #95. Update the file's PRIVACY header
   (it currently states raw "MUST NEVER appear in a LakeRecord").
2. **The 5 synthesizers + connectors:** `gmail-synthesize.ts`, `calendar-synthesize.ts`,
   `text-synthesize.ts`, plus the connector `read()` sites (`packages/connections/src/connectors/`,
   `server-connectors.ts`). `read()` currently synthesize-and-discards the raw body; it must now ALSO
   emit the governed raw chunks onto the `LakeRecord`.
3. **Privacy lint + the runtime gate (both must be NARROWED, not disabled):**
   - `packages/connector-factory/src/privacy-lint.ts` (the static lint; devex flagged it, it has a
     red-on-raw test): teach it that raw is allowed ONLY in the designated `rawChunks` field.
   - `apps/api/test/privacy/durable-write-assertion.ts` (the runtime gate; REDs on any durable raw or
     any surviving `EpisodeRaw`, imported by M3/M4/M5 + #95's `synthesis-pipeline.integration.test.ts`):
     rework for governed-raw. Raw is now allowed in `Chunk.rawText`; the gate still fails if raw leaks
     into breadcrumb/derived/participant columns, if a row escapes its workspace, or (for non-raw
     fields) if a name/address/per-message-id appears.
4. **Embedding guard: `packages/inference/src/embed.ts`** (email-reject ~262-289, hardcoded posture
   message ~284). Add a `raw:true` / `embedRaw()` branch that skips the PII reject for raw chunk text.
   KEEP the global guard on the query + derived paths (hybrid-search.ts calls `embed()` too). KEEP the
   dimension fail-closed assertion (~374-385).
5. **Chunking: `apps/api/.../ingest/chunk-synthesize.ts`** (double `stripEmails` ~49, ~62): add a
   raw-chunk path that token-windows raw WITHOUT stripping; leave the derived path's stripping intact.
6. **`EpisodeRaw`:** remove the model + `withEpisodeRawBuffer` ONLY after the connector boundary carries
   durable raw (it frees nothing on its own; it is a lifecycle marker).
7. **Section-reference drift (introduced by the governed-raw rewrite of `database.md`):** code comments
   in `types.ts`, `schema.prisma` (EpisodeParticipant), `durable-write-assertion.ts`, `privacy.ts` cite
   "database rules section 2/3" under the OLD numbering. Update these to the renumbered governed-raw
   sections as part of S1.

Two hard constraints everywhere:
- **Embedding dimension is pinned 1024 in FOUR sites** (devex correction): `schema.prisma`
  `Embedding.vector` AND `DerivedEntity.resolutionEmbedding`, `packages/database/src/embeddings.ts`,
  `packages/inference/src/models.ts`. Do not drift any.
- **Tenancy in raw SQL is hand-scoped** ($extends does NOT cover $queryRaw). Every new raw-over-raw
  query AND every hop of the spreading-activation recursive CTE must carry an explicit
  `"workspaceId" = ${workspaceId}` predicate. (security CRITICAL if a CTE hop is unscoped.)

## 2. Stage map (each stage = one human-merge-gated PR, per specToProvenPR)

```
S-1 POSTURE (done in docs; code section-refs in S1)
        │
ENCRYPTION-AT-REST + key separation (precondition of any durable-raw write)
        │
S1 Storage + schema ──► S2 Ingest/connector-seam ──► S3 Recall layer ──► S4 Loop
                              │                            │
        purge endpoint + access audit land WITH S1/S2/S3 (not deferred)
```

S3 depends on S1+S2. S4 depends on S3. Encryption gates S2 (the first durable-raw write). S5 cut.

**S0 spike DROPPED (founder decision 2026-06-05):** the validation spike was a de-risking gate to
decide whether governed-raw is worth building. The founder has committed to governed-raw as the
product, so the question the spike answered is moot. The build starts directly at S1. The
specToProvenPR three-gate discipline (proof-in-app + review-to-zero + green CI + human merge) still
applies to every stage S1 through S4. Section 3 below is retained as historical context only.

## 3. S0 SPIKE (throwaway, FIRST, NOT a PR, HARD GATE)

**Operational note for the harness:** S0 produces NO PR, is NOT passed to `/review`, and is NOT
subject to the three gates. Its sole deliverable is the measurement report
`planning/specs/prism-reframe/spike-results.md` and a GO/NO-GO.

**Build (minimal, throwaway branch, `COBRAIN_GOVERNED_RAW` flag fail-closed + pinned non-prod):**
- `prisma db push` a nullable `Chunk.rawText`.
- `embedRaw()` branch + raw chunk path (no stripping), behind the flag.
- A spike retrieval variant beside the real one: `Chunk.rawText` dense + FTS, ACT-R re-rank, and a
  one-hop expand over the LANDED `EpisodeParticipant` edges (and `EntityEdge`).

**Measure (the deliverable, hardened so it can say NO):**
- Corpus: a real connected Gmail mailbox, MANDATORY (not "or mock seed").
- Query set: 20-30 realistic owner-operator business queries, HALF written blind by the non-author
  (Sebastian), plus the "dad's gift" personal-memory control. Blind hand-labeling.
- Sweep, do not guess: chunk size + overlap, embedding query/passage prefix (mxbai needs it), and
  raw-vs-derived, on BOTH embedders (Ollama `mxbai-embed-large` dev AND gateway
  `text-embedding-3-small` prod), recording which embedder each number came from.
- Carry ONE scenario past retrieval into a drafted proposal (prove loop-value, not just recall).
- Record backfill time + query latency alongside the recall delta.
- **GATE: a PRE-REGISTERED numeric threshold** (e.g. raw answers >= N percent more business queries
  correctly than derived, set before measuring). Met to proceed; missed to stop and reconsider.

## 4. Encryption-at-rest (precondition, ships before S2)

The raw+derived zone is encrypted at rest with key separation from other zones (extends SR-10),
INCLUDING the `Embedding` table. This lands before the first durable-raw write (S2). Envelope-per-
workspace column encryption on `rawText` is a documented later upgrade. (security CRITICAL: rev 1 had
this parallel/pre-GA, which leaves real raw unencrypted in tables + backups during the build window.)

## 5. S1 Storage + schema (PR 1)

**Schema (`packages/database/prisma/schema.prisma`):**
- `Chunk`: add `rawText String` (durable raw, encrypted zone), keep `derivedText String?` (optional
  enrichment), add retention (`expiresAt`, `purgedAt`) + ACT-R counters (`lastAccessedAt`,
  `accessCount`).
- `EntityEdge`: additive `weight Float @default(1)`, `lastReinforcedAt DateTime?`.
- `EpisodeParticipant`: already landed (#95). Confirm it is the spreading-activation substrate; add any
  index needed for multi-hop traversal (it has `@@index([workspaceId, role, participantHandle])` and
  `@@index([episodeId])` today).
- Remove `EpisodeRaw` + `Episode.raw` + `withEpisodeRawBuffer` (only meaningful once S2 carries raw).
- Update the `database rules section N` comments to the governed-raw numbering.

**Migration:** `npm run db:migrate` + `manual-indexes.sql`: add a GIN FTS index over `Chunk.rawText`.
HNSW: vectors are now over raw, same 1024-dim. **Index poisoning (arch):** derived-computed and
raw-computed vectors must not mix in one index silently; do a versioned cutover (rebuild embeddings
over raw, or tag embedding-space + filter), not an in-place reinterpret.

**Privacy gate:** rework `durable-write-assertion.ts` for governed-raw in this PR (so it stops REDing
on the very thing we are about to write), keeping all non-raw protections.

**Proof:** migrate up clean; FTS + HNSW indexes exist; the reworked gate passes a governed-raw write and
still fails a leaked name/address/cross-tenant row; founder-loop e2e green.

## 6. S2 Ingest / connector-seam (PR 2) [the dominant cost]

**Code (the connector boundary, per section 1):**
- Extend `LakeRecord` with the governed raw payload; update the PRIVACY header.
- Each connector `read()` emits governed raw chunks (token-windowed ~512 tok, overlap) alongside
  `derived`; thread through `EpisodeToPersist` (`ingest-gmail.ts`) and `persistEpisode`/`persistChunk`
  (`brain-sinks.ts`), in the existing per-episode transaction.
- `embedRaw()` over raw chunks; narrow `chunk-synthesize.ts` raw path (no strip).
- Narrow `privacy-lint.ts` (raw allowed only in `rawChunks`); keep it red on any other raw leak.
- Move blocking per-episode LLM synthesis OFF the hot path into async enrichment (entities, EntityEdge,
  optional `derivedText` distillation, facts/summaries). **Read-after-write (arch + product):** specify
  the consistency contract for the structured-query tools and detectors that read derived tables (they
  now lag); make async-enrichment-queue health a LOUD asserted invariant from this PR.

**Proof:** connect a real Gmail; `Chunk.rawText` populated + raw embeddings present; a query returns a
raw-grounded answer with a chunk citation; the gate + lint pass; the async queue health invariant fires;
founder-loop e2e green.

## 7. S3 Recall layer (PR 3)

**Code:**
- `hybrid-search.ts`: point dense + FTS legs at `Chunk.rawText`; keep RRF (k=60), the dense-distance
  ceiling, and hand-scoped workspaceId. **FTS expression must byte-match the S1 GIN index** (devex: a
  mismatch silently seq-scans and still passes a naive proof).
- New `retrieval/actr-rerank.ts`: `0.7*sim + 0.3*sigma(B+S)`, B from `lastAccessedAt`/`accessCount`;
  write back `accessCount` on retrieval. Constants tuned on the S0 sweep, recorded per embedder.
- New `retrieval/spreading-activation.ts`: from candidate chunks' episodes, expand over
  `EpisodeParticipant` (person to episode bipartite) and the `participantEntityId` to `DerivedEntity`
  to `EntityEdge` bridge, via a recursive CTE: fan dampening `1/ln(fan+e)`, lateral inhibition top-7,
  edge `weight` as conductance, **`workspaceId` scoped at EVERY hop**, fan-out bounded (DoS).
- `router.ts`: compose from raw with direct chunk citations; keep the deterministic faithfulness gate +
  honest-decline. Add the third reply state (design): "not indexed yet" distinct from "don't know" and
  "still retrieving."

**Proof:** the "dad's gift" control answers with a chunk citation; a linking query surfaces a memory the
flat index misses; a cross-tenant CTE test proves no edge walks out of the workspace; founder-loop e2e
green.

## 8. S4 Loop adaptation (PR 4)

Structural detectors unchanged. Content-proposal pass over `Chunk.rawText` (gate it for voice +
faithfulness, design AI-slop flag). Edge reinforce/decay/prune over `EntityEdge` (+ optionally
`EpisodeParticipant` recency). Approval, ledger, learning unchanged. **Proof:** founder-loop e2e
(connect, ask, propose, approve) green.

## 9. Security / custodian (folded into the stages, NOT deferred)

- Encryption-at-rest + key separation: PRECONDITION of S2 (section 4).
- Purge endpoint (right-to-delete): lands with S1/S2; reaches raw chunks + vectors + FTS artifacts +
  edges + `EpisodeParticipant` + ledger refs (tombstone-by-append, do not break the integrity hash) +
  backups.
- Access audit on raw reads: lands by S3 (not deferred past it).
- `COBRAIN_GOVERNED_RAW`: fail-closed, pinned non-prod (mirror the existing
  `__setEmbedRunnerForTests` production-throw guard).
- Cross-tenant: every raw-SQL leg + every CTE hop workspace-scoped; recursive-CTE fan-out bounded.

## 10. Design (a pass required before S2/S3 reach users)

Rev 1 was design-silent. Before S2/S3 surface to users, design: the indexing / partial-ready / ready
state (newest-first indexing + a coverage indicator, since "instantly query 1-2 years" collides with an
embed-bound multi-year backfill); the three-way reply state; the four interaction states
(loading/partial/empty/error) on indexing, retrieval, and purge; the purge confirm + irreversibility +
receipt flow; accessibility (ARIA live regions for streaming/indexing, keyboard citation expand,
non-color stale cues); and the trust-reframe copy ("never hold your raw" to "encrypted/purgeable").
Does not block the S0 spike.

## 11. Per-stage gates (specToProvenPR)

Every S1-S4 stage is DONE only when all three hold at once: PROOF in the running app with an independent
cross-check + `/review` zero at every severity + full suite/CI green. Then open the PR and STOP for human
merge. S0 is exempt (throwaway; deliverable is the measurement report).

## 12. Open decisions to settle BEFORE code (product)

- Retention default number (governed-raw needs a concrete GA value).
- `derivedText`'s role once raw recall is proven (additive enrichment vs loop-support cache vs dropped).
- ACT-R decay `d` + 0.7/0.3 blend, chunk window/overlap, spreading-activation hop limit + inhibition
  width: all tuned on the S0 sweep, not guessed.

## 13. Reconcile with in-flight / landed work

- **agent-data-access epic is LANDING on main, not "7 worktrees."** #95 = Phase 1 Stage 1a
  (EpisodeParticipant). Build the recall layer ON the landed activity graph; coordinate stage ordering
  with that epic rather than treating it as separate. See `planning/specs/agent-data-access/DESIGN.md`.
- **#72 added EpisodeKinds** (ISSUE_TRACKER_ITEM, CRM_RECORD, PAYMENT, SUPPORT_TICKET): governed-raw
  chunking must handle these kinds too as connectors land.
