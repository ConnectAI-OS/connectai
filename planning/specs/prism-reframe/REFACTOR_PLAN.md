# ConnectAI Brain Reframe: Prism-Style Raw-Memory + On-Demand Synthesis

> Status: DRAFT v1 (for /autoplan stress test). Author: founder + Claude. No em dashes (CLAUDE.md).
> Premise: ConnectAI has NO users yet. This is a clean reframe, not a migration. The
> previously BINDING privacy posture (derived-durable, raw-ephemeral) is reopened as a
> design choice.

## 1. The thesis (why reframe)

The current brain is **derive-then-discard**: ingest pulls raw provider content, an LLM
synthesizes it into durable derived facts/summaries/chunks, embeds the DERIVED text, then
drops the raw under a 1-hour TTL. Query answers are composed only from that pre-derived
layer; the model never reads raw content.

Three problems:

1. **Long-tail recall gap.** A question can only be answered if the synthesizer happened to
   extract that exact fact. "What did my dad think of his gift" (sentiment buried in an email
   body) is unanswerable unless ingest pre-distilled it. Derive-then-discard structurally
   throws away the long tail.
2. **Ingest cost ceiling.** Per-episode LLM synthesis is the expensive step, so the initial
   ingest window is kept small (recent weeks). That delays value and caps recall.
3. **UX.** Owners want to connect and immediately ask anything across their whole history.

The prism-coder / prism-mcp pattern inverts this: ingest raw cheaply (chunk + embed, no
blocking synthesis), store it as durable memory, and let the LLM **build the answer on the
fly** from retrieved raw content per query. Insight generation moves from ingest-time
(pre-extracted, lossy) to query-time (on-demand, complete).

## 2. The bet and the posture flip

**Adopt GOVERNED-RAW.** Durably store raw content, per-tenant, encrypted at rest, RLS-scoped,
retention-bounded, never used as training data, owner-purgeable. This was the documented
"Option B" in the pivot (PRODUCT_ROADMAP section "Privacy posture"), rejected in favor of
derived-durable on 2026-05-29. With no users, we reverse it cleanly.

**Reframe the trust story** from "we never hold your raw data" to "your data is encrypted,
isolated to your workspace, never trained on, retention you control, one-tap purgeable." This
is still a strong, defensible trust posture (it is what most trusted SaaS offer) and it
matches prism's local-first ethos. Privacy stays a feature; the claim changes.

This decision GATES the whole refactor and is a founder-level call. Phase 0 makes it
explicit and rewrites `.claude/rules/database.md`.

## 3. Target architecture (prism mapping onto the company brain)

Three memory tiers (prism's episodic / semantic / procedural), retrieved by a hybrid cascade:

- **Episodic memory (new core).** Durable raw chunks: `{ workspaceId, episodeId, seq, text
  (raw, encrypted), embedding (over raw), breadcrumb, provider, occurredAt, tokens }`. This
  is what retrieval runs over. Replaces the derived-only Chunk index.
- **Semantic memory.** Resolved `DerivedEntity` + `EntityEdge` knowledge graph, derived
  ASYNC (non-blocking) from chunks for graph-augmented retrieval ("who is dad", "what relates
  to this account"). Kept from today, but moved off the ingest hot path.
- **Procedural memory.** `ProceduralRecord` (voice / policies / playbooks), owner-confirmed.
  This is the LEARNING layer and the durable, owner-authored asset. Unchanged in spirit.

**Retrieval cascade** (prism's tiered lookup): pgvector HNSW (dense, over raw embeddings) +
Postgres FTS (lexical, over raw text) + optional graph traversal (expand related entities) ->
rerank -> assemble context -> LLM composes a cited answer. Honest-decline when retrieval is
empty (keep the "derived; source no longer available" + "nothing connected" discipline).

**On-demand synthesis.** Answers, and most insights, are generated per query from retrieved
raw + breadcrumbs. Nothing must be pre-extracted for a question to be answerable.

**The loop (sense -> propose -> act -> learn) is preserved**, re-sourced:
- Structural detectors (unanswered_email, quiet_thread) are timing/direction based and run
  over durable Episode metadata: unchanged.
- Content proposals (drafts, nudges) come from a periodic lightweight LLM pass over recent
  chunks (or on demand), not from a pre-derived fact table.
- Approval, action ledger, and learning-from-edits: unchanged.

## 4. What stays / changes / dies

| Component | Disposition |
|-----------|-------------|
| Connectors (Gmail, Calendar, browser-agent, Granola/Slack/Notion) | STAY (the "sense" layer) |
| Episode (canonical unit + breadcrumb) | STAY |
| Entity resolution + knowledge graph | STAY, moved to async enrichment |
| ProceduralRecord + learning + approval + action ledger | STAY |
| RLS / tenancy / vault credential separation | STAY (hardened) |
| Chunk index | CHANGE: now over RAW text + embeddings-over-raw (encrypted) |
| Ingest synthesis (per-episode LLM extraction) | CHANGE: drop from the hot path; chunk+embed instead; optional async distillation |
| Query tools + compose | CHANGE: retrieve raw, compose from raw with citations |
| BrainFact (pre-derived facts) | DEMOTE: optional async-derived cache for the loop, not the retrieval source of truth |
| EpisodeRaw 1-hour TTL drop | DIE: raw is now durable |
| Privacy rule (`database.md`) | REWRITE: derived-durable -> governed-raw |

## 5. Component designs

### 5.1 Storage and schema
- New/repurposed `Chunk`: raw `text` column-encrypted (envelope: per-workspace data key
  wrapped by a workspace KEK in the vault); `embedding` vector stored plaintext (pgvector
  needs it for ANN); breadcrumb; retention metadata (`expiresAt`, `purgedAt`).
- Drop `EpisodeRaw` TTL-drop; raw persists in `Chunk`.
- Retention: per-workspace policy (default e.g. 24 months), a sweep job, and a hard purge
  endpoint (right-to-delete).
- Clean rebuild of the schema (no users => drop and recreate; no migration backfill).

### 5.2 Ingest pipeline (cheap, big window)
- Connector reads raw -> normalize to Episode -> chunk (token-windowed, ~512 tok, overlap)
  -> embed (local Ollama mxbai-embed-large, cheap) -> encrypt text -> store.
- No blocking LLM synthesis. Ingest is embed-bound, not LLM-bound, so the initial backfill
  can be 1 to 2 years instead of weeks.
- Async enrichment workers (separate queue, best-effort): entity resolution + edge
  synthesis; optional fact distillation for the loop.
- Incremental: only new episodes on each tick.

### 5.3 Retrieval and query
- Hybrid: pgvector ANN over raw embeddings + FTS over raw text + optional graph expansion.
- Rerank top-k, assemble a token-budgeted context window, LLM composes a cited answer.
- Citations point at chunk ids + breadcrumbs; "view source" re-fetch stays best-effort.
- Honest-decline preserved.

### 5.4 The loop
- Keep structural detectors over Episode metadata.
- Add a periodic "what needs attention" LLM pass over recent chunks for content proposals
  (or generate proposals on demand from a query).
- Approval + ledger + learning unchanged.

### 5.5 Privacy and security
- Encryption at rest (column-level for raw text via envelope encryption; DB-at-rest for the
  vector index), key separation (vault holds KEKs), strict RLS, per-workspace isolation.
- Retention + purge (compliance: right-to-delete, configurable retention).
- Residual risks to document: embedding-inversion (vectors are a lossy reconstruction
  surface, stored plaintext for ANN), breach blast radius (now includes raw), insider access.

## 6. Phased delivery

- **P0 Posture + threat model + privacy rewrite** (GATE). Rewrite `database.md` to
  governed-raw; threat model; encryption + key-management design; retention/purge policy.
- **P1 Storage + schema.** Raw chunk store (encrypted), embeddings-over-raw, retention.
  Clean rebuild.
- **P2 Ingest rewrite + backfill.** Chunk+embed pipeline; remove blocking synthesis; large
  initial window; async enrichment queue.
- **P3 Retrieval + query rewrite.** Hybrid cascade over raw; rerank; compose; honest-decline.
- **P4 Loop adaptation.** Structural detectors + content-proposal pass; keep learning/approval.
- **P5 Knowledge graph.** Entity edges + graph-augmented retrieval.
- **P6 (optional) MCP exposure.** Expose the company brain as an MCP memory server (the
  prism-mcp product surface) so agents/tools query it directly.

## 7. Risks and open decisions

1. **Encryption vs searchability.** Column-encrypting raw text breaks Postgres FTS and forces
   decrypt-on-read. Options: (a) DB-at-rest encryption only (FTS works, weaker column
   isolation), (b) column-encrypt + vector-only retrieval (no FTS), (c) column-encrypt +
   decrypt-on-read for FTS candidates. OPEN.
2. **Retrieval quality / hallucination.** Raw-RAG is noisier than curated facts. Needs strong
   chunking, reranking, citation-grounded compose, and decline discipline.
3. **Query latency + cost.** LLM per query + retrieval. Cost shifts from ingest to query;
   net depends on query:ingest ratio. Needs a cost model.
4. **Loop proposal quality** without a pre-derived fact layer.
5. **Liability / compliance.** Becoming a PII custodian: breach, retention, right-to-delete,
   DPA/subprocessor posture.
6. **Overlap with in-flight `agent-data-access` work** (generic query over sources): fold in,
   do not fork.
7. **Scope / MVP cut.** What is the smallest end-to-end slice that proves the thesis (one
   connector, raw chunk store, hybrid retrieval, on-demand compose, the founder-loop e2e)?

## 8. Cost model (to validate)
- Ingest: embed-only (local Ollama) ~ near-zero marginal LLM cost; storage grows with raw.
- Query: one retrieval + one compose LLM call per question.
- Net vs today: cheaper ingest + bigger window; query cost scales with usage.

## 9. Success criteria
- "What did my dad think of his gift" is answerable from a connected mailbox without any
  pre-extraction, with a citation to the source thread.
- Connect -> a 1 to 2 year window is queryable within minutes.
- The founder-loop e2e (connect -> ask -> approve) stays green.
- Privacy posture is explicitly governed-raw with encryption, retention, and purge.
