# Brain Recall v3: Governed-Raw (durable) + Prism Recall Algorithms

> Status: v3, supersedes v2. Founder decision (2026-06-05): hold chunked raw durably for
> maximum recall and linking. No em dashes (CLAUDE.md).
> v2 kept derived-durable and closed the recall gap with locate-and-refetch (no durable raw).
> v3 makes the deliberate, separately-approved posture flip the binding rule always anticipated:
> ConnectAI now durably stores chunked raw content, per-workspace, encrypted at rest in a
> key-separated zone, and runs the prism recall algorithms over that full substrate.

## 1. The decision (and what it commits us to)

The founder reversed the Phase-0 posture. ConnectAI becomes a durable custodian of
third-party PII (raw provider content). This is legitimate, founder-level, and clean: with
zero users it is a design choice, not a migration. `database.md` section 1 always scoped
governed-raw as "a deliberate, separately-approved privacy-rule change." This is that change.

It commits us to real (not optional) work: encryption at rest with key separation, a retention
policy with a hard purge path (right-to-delete), a never-trained-on guarantee, and a
DPA/subprocessor posture. Section 7 sizes that work.

Two forks resolved at decision time:

- **Encryption / searchability:** DB-at-rest encryption in a key-separated zone (extends
  SR-10's encrypted derived zone to include raw). Postgres FTS AND pgvector both run natively
  over raw, so lexical recall (exact invoice numbers, SKUs, error codes, names) and semantic
  recall both work from day one. Column-level envelope-per-workspace is a documented upgrade,
  deferred because vectors are stored plaintext for ANN anyway (embedding-inversion already
  bounds how much column encryption buys while the vector leaks).
- **Scope:** durable raw is the platform DEFAULT for every tenant. It is the product. The
  trust story shifts from "we never hold your raw" to "encrypted, workspace-isolated, never
  trained on, retention you control, one-tap purgeable."

## 2. Why durable raw and the prism algorithms reinforce each other

v2's synthesis recommended adopting prism's recall ALGORITHMS while refusing its durable-raw
WAREHOUSE. The founder's decision dissolves that split, and makes the algorithms stronger:

- **Spreading activation** spreads over a link graph. Over a derived-only substrate it links
  the facts synthesis happened to extract (lossy). Over durable raw chunks it links actual
  content, so the "dad's gift" sentiment, the thread, and the related account co-activate
  because the raw is all present and edge-connected. This is the "maximum linking" the founder
  asked for.
- **Embeddings-over-raw** (now durable) give locate that is not gated on what synthesis chose
  to keep. This is the "maximum recall" half.
- **ACT-R re-rank, CLUSTER consolidation, reinforce/decay edges** all operate identically, but
  now over the complete substrate instead of a distillation.

So nothing from the prism deep-dive is refused on storage grounds anymore. Only the
genuinely-wrong-substrate items stay out (HRR dead code, HDC routing, local-first SQLite,
offline LLM fleet, TurboQuant/Web Scholar/Hivemind product surfaces).

## 3. Target architecture

```
INGEST (rewritten, cheap, big window)
  connector -> Episode (canonical unit + breadcrumb)
            -> chunk (~512 tok, overlap)
            -> embed over RAW (local Ollama at dev, prod embed provider)
            -> store durable: Chunk{ rawText (encrypted-at-rest zone), embedding, breadcrumb,
                                     provider, occurredAt, tokens, retention }
            -> async enrichment (best-effort, off hot path): entity resolution + EntityEdge,
               optional fact distillation for the loop
  No blocking per-episode LLM synthesis on the hot path. Ingest is embed-bound, so the
  initial backfill window is 1-2 years, not weeks.

RECALL (hybrid over raw + the prism quality layer)
  hybrid-search (RRF, exists): pgvector ANN over raw embeddings + Postgres FTS over raw text
        |  candidates
        +--> (1) ACT-R recency/frequency re-rank   0.7*sim + 0.3*sigma(B+S), B = ln(sum t^-d)
        +--> (2) spreading activation over EntityEdge (fan-dampen 1/ln(fan+e), top-7 inhibition)
        |  re-ranked, graph-enriched context window (token-budgeted)
  router.ts (faithfulness gate, exists) -> compose cited answer | honest-decline

LEARNING LOOP (on top, the moat, unchanged in spirit)
  structural detectors over Episode metadata (unanswered_email, quiet_thread): unchanged
  content proposals: query-time / periodic LLM pass over chunks (not a pre-derived fact table)
  approval + action ledger + learning-from-edits: unchanged
  edges reinforce on use / decay when stale / prune below threshold
  CLUSTER consolidation rolls many episodes into higher-order Summary rows (today unused)
```

## 4. The recall-quality layer (prism algorithms, ranked, now over raw)

| # | Algorithm | Lift | Maps onto | Source in prism |
|---|-----------|------|-----------|-----------------|
| 1 | Spreading activation graph recall | Biggest. Co-activates linked memories over the activity graph | `EpisodeParticipant` (landed #95: opaque-handle person-to-episode edges, with a `participantEntityId` bridge to `DerivedEntity`) + `EntityEdge`, walked by a re-rank stage | `src/memory/spreadingActivation.ts` |
| 2 | ACT-R recency/frequency re-rank | Recent/frequent memories surface first; ~1 file | re-rank over hybrid-search candidates | `src/utils/actrActivation.ts` |
| 3 | Typed/weighted EntityEdge + reinforce/decay/prune | Self-tuning graph; edges gain/lose weight with use | `EntityEdge` is already a real from/to model (populated by entity-resolve, read one-hop by get-entity); ADD `weight` + `lastReinforcedAt` (additive, not a stub promotion) | `supabase/migrations/033_memory_links.sql` |
| 4 | CLUSTER consolidation | Long-horizon recall ("the Q2 Acme negotiation") | `Summary` CLUSTER granularity (defined, unused) | `017_ledger_compaction.sql`, `compactionHandler.ts` |
| 5 | Explicit tiered cascade | Predictable degrade across vector/lexical/graph | `router.ts` + `hybrid-search.ts` | docs/ARCHITECTURE.md |

Items 1-2 are the headline and the cheapest (re-rank passes over candidates already retrieved).
DO NOT ADOPT: HRR, HDC routing, local-first SQLite, offline LLM fleet, TurboQuant, Web
Scholar, Hivemind (wrong substrate / out of scope).

## 5. What stays / changes / dies

| Component | Disposition |
|-----------|-------------|
| Connectors (Gmail, Calendar, browser-agent, Granola/Slack/Notion) | STAY (sense layer) |
| Episode (canonical unit + breadcrumb) | STAY |
| Entity resolution + EntityEdge graph + EpisodeParticipant activity graph (#95) | STAY, moved to async enrichment, prism algorithms added; EntityEdge gets additive weight/decay, EpisodeParticipant is the landed person-to-episode substrate for spreading activation |
| ProceduralRecord + learning + approval + action ledger | STAY (the moat) |
| RLS / tenancy / vault credential separation | STAY (hardened; now also guards raw) |
| hybrid-search.ts (RRF) | EXTEND: now runs over raw embeddings + raw FTS, plus the re-rank layer |
| router.ts (faithfulness gate, honest-decline) | KEEP: grounding is now direct (cite the durable chunk), not best-effort re-fetch |
| Summary CLUSTER granularity | ACTIVATE: consolidation rollups |
| Chunk index | CHANGE: now holds durable raw text (encrypted-at-rest zone) + embeddings-over-raw |
| Ingest synthesis (blocking per-episode LLM) | CHANGE: off the hot path; chunk+embed; optional async distillation |
| BrainFact (pre-derived facts) | DEMOTE: async-derived cache for the loop, not the retrieval source of truth |
| EpisodeRaw 1-hour TTL drop | DIE: raw is now durable in Chunk |
| Connector LakeRecord contract (forbids raw) | CHANGE: raw may now cross the seam into durable storage (see section 9) |
| Privacy rule (database.md) | REWRITE: derived-durable -> governed-raw default (this v3 + the rule edit) |

## 6. Storage and schema

- `Chunk`: add `rawText` (durable, in the encrypted-at-rest key-separated zone), keep
  `embedding` (now over raw, plaintext for ANN), keep `derivedText` (optional async
  distillation), breadcrumb, `provider`, `occurredAt`, `tokens`, retention metadata
  (`expiresAt`, `purgedAt`), access counters for ACT-R (`lastAccessedAt`, `accessCount`).
- `EntityEdge`: already a real from/to edge (populated, one-hop read). ADD `weight`,
  `lastReinforcedAt` and reinforce/decay/prune jobs (lift prism's RPC shapes). Additive, not a
  stub promotion.
- `EpisodeParticipant`: landed (#95). The opaque-handle person-to-episode activity-graph edge that
  spreading activation traverses, with `participantEntityId` bridging to `DerivedEntity`.
- `Summary`: activate CLUSTER granularity (consolidation rollups).
- Drop `EpisodeRaw` TTL-drop.
- Clean rebuild (no users => drop and recreate, no backfill migration).
- Retention: per-workspace policy (default proposed: indefinite-with-purge, configurable), a
  sweep job for expiry, and a hard purge endpoint (right-to-delete) that removes raw + vectors
  + derived rows + ledger references for a workspace.

## 7. Privacy and security (the custodian work, now load-bearing)

- **Encryption at rest, key-separated zone.** Extend SR-10's encrypted derived zone to include
  raw chunks. The vault + this zone are the two crown jewels. Envelope-per-workspace column
  encryption is a documented upgrade, not blocking.
- **Tenancy.** Strict RLS, per-workspace isolation on every raw/vector/edge row. Cross-tenant
  vector-index isolation is a named control (one index, RLS-filtered, or per-tenant partition).
- **Never trained on.** Explicit guarantee in posture + code (no raw or vectors leave the
  tenant boundary into any training path).
- **Retention + purge.** Configurable retention, sweep job, hard purge endpoint. Right-to-delete
  is a product feature, not an afterthought.
- **Secrets unchanged.** Vault (Infisical) still holds all credential/session plaintext; DB
  rows hold only vault keys + non-sensitive metadata. No secrets in DB, ever.
- **Residual risks to document (not hand-wave):** embedding-inversion (vectors are a lossy
  reconstruction surface, plaintext for ANN), breach blast radius now includes raw, insider
  access. Mitigations: access audit on raw reads, least-privilege, the key-separated zone.
- **Compliance:** DPA/subprocessor posture, lawful-basis story for processing third-party PII,
  GDPR Art 28/6 alignment. Pre-GA blocker, not pre-spike.

## 8. Phasing

- **P0 Posture + rule rewrite (GATE, this change).** Rewrite `database.md` to governed-raw
  default; record the threat model + encryption/key-separation + retention/purge design. The
  rule edit ships alongside this plan.
- **P1 Storage + schema.** Durable raw `Chunk` in the encrypted zone, embeddings-over-raw, FTS
  over raw, EntityEdge promotion, Summary CLUSTER, retention metadata. Clean rebuild.
- **P2 Ingest rewrite + backfill.** Chunk+embed pipeline, blocking synthesis off the hot path,
  1-2 year initial window, async enrichment queue (entities + edges + optional distillation).
- **P3 Recall layer.** Extend hybrid-search over raw; add (1) ACT-R re-rank and (2) spreading
  activation; keep router faithfulness gate + honest-decline; direct chunk citations.
- **P4 Loop adaptation.** Structural detectors + content-proposal pass over chunks; edge
  reinforce/decay/prune; keep approval/ledger/learning.
- **P5 Consolidation.** CLUSTER rollups (prism compaction shape) for long-horizon recall.
- **P-spike (do first, throwaway):** prove recall lift. Stand up durable raw on ONE connector
  (Gmail) over a real mailbox, run hybrid + ACT-R re-rank + spreading activation, and measure
  recall vs the current derived path on a real business query set (plus the "dad's gift"
  control). This validates the bet before the full rebuild, and is the fastest path to the
  founder-loop e2e staying green.

## 9. Reconcile with in-flight work

- **Connector LakeRecord contract.** Today `LakeRecord` carries derived text + breadcrumb +
  opaque participant handles, and forbids raw bodies. v3 adds a governed raw payload to it. #95
  shows the exact pattern: `participants: ParticipantRef[]` was added as a new privacy-governed
  field with the durable-write gate extended to scan it. We follow that for raw (extend the
  contract + narrow the lint/gate, do NOT disable them). The connectors-core package, the 5
  synthesizers, privacy-lint, and the connector-platform epic are the real seam. See
  `IMPLEMENTATION_PLAN.md` sections 1 and 6.
- **agent-data-access is LANDING on main, not "7 worktrees."** #95 = Phase 1 Stage 1a
  (`EpisodeParticipant` activity-graph edge). The recall layer builds ON that landed graph; stage
  ordering coordinates with that epic rather than forking. Its DSL-over-RLS-views query layer
  stays; recall now reads durable raw + the re-rank layer rather than only derived rows.
- **EpisodeRaw.** A lifecycle marker that stores no raw body; removing it frees nothing on its
  own. It is removed only once the connector boundary carries durable raw (IMPLEMENTATION_PLAN S2).

## 10. Trust story (reframed, still strong)

From "we never hold your raw data" to: "your data is encrypted at rest and isolated to your
workspace, never used to train any model, retained on a schedule you control, and purgeable in
one tap." This is the posture most trusted SaaS already offer, and it is what makes total
recall possible. Privacy stays a feature; the claim changes.

## 11. database.md amendments (applied alongside this plan)

- Posture line: DERIVED-DURABLE, RAW-EPHEMERAL -> GOVERNED-RAW DEFAULT (founder decision
  2026-06-05).
- Section 2 (FORBIDDEN durable): replaced by governed-raw discipline (allowed durable raw,
  with the controls in section 7 here).
- Section 3 (ALLOWED durable): add durable raw chunks + embeddings-over-raw + FTS-over-raw.
- EpisodeRaw TTL zone: removed.
- Grounding (section 6): now direct citation of the durable chunk; dead-breadcrumb handling
  retained for upstream-deleted sources, but recall no longer depends on the source existing.
- Secrets/key-separation (section 5): unchanged, zone extended to cover raw.

## 12. Success criteria

- "What did my dad think of his gift" is answerable from a connected mailbox with a citation
  to the source chunk, no pre-extraction required.
- A real owner-operator business query (overdue invoice, cold lead, exact PO number) is
  answered with both lexical and semantic recall over durable raw.
- Connect -> a 1-2 year window is queryable within minutes.
- Spreading activation surfaces a linked memory the flat index misses (the "linking" proof).
- The founder-loop e2e (connect -> ask -> approve) stays green.
- Encryption-at-rest + key separation + retention + one-tap purge are all live.
