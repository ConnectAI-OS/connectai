# ConnectAI Engineering Roadmap

> Engineering decision log for the build. Date: 2026-05-29.
> Reads on top of `SELF_IMPROVING_COMPANY_PIVOT.md` (architecture, §2 in particular) and `PRODUCT_ROADMAP.md` (the v0.1 to v1.0 release sequence). Those say *what* to build and *in what order*. This doc makes the *granular engineering decisions*, especially the hard one: how to diarize and synthesize heterogeneous data into a brain that supports semantic and intent-based queries.
> Format: an ADR-style decision log. Each decision states the options, the recommendation, the why, and when to revisit. Recommendations are grounded in 2025-2026 best practice; figures sourced from vendors are flagged as directional, and the architecture does not depend on them.

---

## 1. The brain pipeline

Everything in this doc serves one pipeline: heterogeneous source data becomes a queryable company brain.

```mermaid
flowchart TD
    subgraph Sources
        G[Gmail threads]
        S[Slack messages]
        T[Granola / meeting transcripts]
        C[CRM rows]
        Cal[Calendar]
        D[Docs]
    end
    Sources --> Ep[Episode log\nlossless, canonical, bi-temporal\nper-source raw payload + Episode row]
    Ep --> Chunk[Chunk + embed\nrecursive 400-512 tok, turn-first\npgvector HNSW]
    Ep --> Extract[LLM extract\nentities + typed relations + claims]
    Extract --> ER[Entity resolution\nRules to LLM (no ML tier at MVP-0)\ndeterministic key authoritative]
    ER --> Facts[Fact store\nbi-temporal, supersedes, status\nepisodic / semantic / procedural]
    Facts --> Sum[Multi-granularity summaries\nepisode / entity / cluster]
    Chunk --> Retr[Hybrid retrieval\ndense + BM25, RRF, rerank]
    Facts --> Retr
    Sum --> Retr
    Retr --> Tools[Typed intent tools\nsemantic_search, get_entity, get_entity_history,\nlookup_policy, whats_changed, as_of, find_stale]
    Tools --> Agent[Agent / loop runtime\nintent -> tool + args]
```

(The diagram shows the full vision, including post-MVP sources such as CRM and Docs. The MVP-0 connector set is narrower: Gmail, Calendar, Slack, Granola, per the §10 v0.5 row.)

Two layers are load-bearing and recur in every mature system: a **lossless episode log** (raw, canonical, never thrown away) and a **derived knowledge layer** (entities, facts, summaries) distilled from it. The episode log is the source of truth and the citation anchor; the derived layer is what agents query and what gets superseded over time. The derived layer is the Company Brain from `SELF_IMPROVING_COMPANY_PIVOT.md` §2.2.

**Privacy posture (settled).** The Phase 0 privacy posture decision (`PIVOT` §5) is **resolved: governed-raw** (founder decision 2026-06-05, superseding the 2026-05-29 derived-durable call; the binding rule is `.claude/rules/database.md` §1). ConnectAI durably stores chunked raw provider content (`Chunk.rawText`) per-workspace, encrypted at rest in a key-separated zone, retention-controlled and one-tap purgeable, so the recall layer runs over the full raw substrate rather than a lossy derived distillation. `EpisodeRaw` is a transient, TTL-bounded staging buffer ahead of chunking, not the durable substrate. The derived brain (ED-12 through ED-15), retrieval, and the typed tools are otherwise as described below; the durable substrate they ground against is the governed raw chunk, not breadcrumbs alone.

---

## 2. Ingestion and the canonical model

### ED-1: Two-layer model (lossless episodes, derived knowledge)
**Decision.** Every source maps to an append-only `Episode` (the atomic unit of "something happened") and a separate derived layer (entities, facts, summaries) built from episodes.
**Why.** This split is the single most consistent design across Zep/Graphiti, GraphRAG, and RAGFlow. The episode log gives lossless provenance and citation; the derived layer gives queryable, superseded-over-time knowledge. Conflating them makes corrections and reversibility impossible.
**Revisit.** Never for the MVP. It is foundational.

### ED-2: Per-source raw tables plus a canonical Episode row
**Options.** (A) one `Episode` table with a source-specific JSON payload; (B) per-source raw tables (GmailMessage, SlackMessage, ...) plus a unified `Episode` row that points at them; (C) graph-native from day one.
**Recommendation: B.** A normalized `Episode` row (`id`, `source`, `source_ref`, `conversation_id`, `participants[]`, `event_at`, `ingested_at`, `permalink`, `content_hash`) that references the source-specific raw table.
**Why.** Keeps the canonical log queryable while preserving per-source fidelity, and it matches the existing Stafr adapter convention (per-system tables, additive migration per source, no shared mega-table). Every downstream chunk, fact, and entity carries an `episode_id` for citation and reversibility.
**Revisit.** If the source count explodes and per-source tables become a maintenance drag, collapse low-value sources into option A's JSON payload.

### ED-3: Canonical metadata
**Decision.** Every episode records provenance (source, source_ref, permalink breadcrumb), participants (sender/recipients/speaker as resolvable references), temporal (`event_at` distinct from `ingested_at`, the bi-temporal seed), conversation/thread id (the segmentation key), and structural hints (headings/turns).
**Why.** `event_at` vs `ingested_at` is what later enables "what changed this week" vs "what was true then" (see ED-13, ED-23). The permalink is the breadcrumb that lets an agent re-fetch the raw original live instead of ConnectAI storing it (honors the privacy posture).

---

## 3. Diarization and segmentation

### ED-4: Consume the provider's diarization; do not re-run it
**Decision.** For meeting transcripts (Granola and similar), map the provider's speaker labels onto resolved person entities. Only build a self-hosted diarization path (WhisperX + pyannote, or NVIDIA Sortformer) if ConnectAI ever ingests raw audio it captured itself.
**Why.** Granola-style tools already emit speaker-attributed transcripts. Re-running diarization is wasted cost and worse accuracy than the source. (Flag: Granola's specific engine is undocumented publicly; that it provides diarization is confirmed.)
**Revisit.** Only if ConnectAI starts capturing raw audio directly.

### ED-5: Segment messages and threads by native keys; a message is a turn
**Decision.** Group by native thread keys (Gmail `threadId`, Slack channel + `thread_ts`, meeting id, deal id). Treat each message as a turn, analogous to a diarized utterance. For extraction, pass the current message plus a small rolling window (n is about 4 prior messages) for context.
**Why.** Segmentation here is metadata-driven, not ML. The rolling window is the Zep pattern and is enough context for accurate per-turn extraction without re-processing whole threads.

### ED-6: Chunking is recursive 400-512 tokens, turn-boundary-first
**Options.** Fixed/recursive splitting; semantic chunking; propositional/atomic; late chunking.
**Recommendation.** Recursive 400-512 token chunks with 10-20% overlap as the universal default; for conversational data chunk on turn/message boundaries first and only sub-split long turns. Reserve atomic/propositional extraction for the *fact* layer (ED-9), not the embedding layer. Do not adopt semantic or late chunking at MVP.
**Why.** 2025-2026 benchmarks repeatedly show recursive/fixed chunking matches or beats semantic chunking; semantic buys about 2-3% recall at high cost. Late chunking helps only when cross-chunk references are dense (long legal/research docs).
**Revisit.** Escalate to semantic or late chunking only after a measured retrieval gap on real ConnectAI data. Consider ColPali-style page-image handling only if visually-structured PDFs become a major source (see ED-17).

---

## 4. Synthesis (raw episodes to derived knowledge)

### ED-7: LLM entity and relation extraction, per episode, with a self-check
**Decision.** An LLM extracts entities and typed relations per episode, auto-extracts the speaker/sender as an entity, generates a short entity summary to aid resolution, and runs a reflexion-style self-check to cut hallucinated extractions.
**Why.** LLM extraction is the current default and the entity summary materially improves the resolution step (ED-8). This runs in the scheduled incremental job (ED-22), not at query time.

### ED-8: Entity resolution by cascading Rules, then LLM (no ML tier at MVP-0)
**Decision.** Resolve "the same person/company/deal seen across Gmail + Slack + Granola" with a two-stage pipeline at MVP-0: **blocking** (embedding/semantic clustering to get candidate pairs cheaply, not n-squared string compares), **matching** (escalate only ambiguous pairs: deterministic rules first, then an LLM resolution prompt for the hard ones), **merging** (consolidate; fields become deduplicated lists). Concretely: embed each entity (about 1024 dims), cosine + full-text search over existing entity names/summaries, then an LLM decides and rewrites the merged name/summary. **The ML matching tier is CUT from MVP-0.** No MVP-0 source carries a deterministic authoritative key (no CRM is connected), so there is no labeled key to train or justify a dedicated ML matcher: rules handle the unambiguous cases and the LLM handles the hard tail. The ML tier is a scale-up option, not MVP-0: add it only when a high-volume keyed source (a CRM) makes a learned matcher worth its cost.
**Hard rule (unchanged, deterministic-key-authoritative).** Where a deterministic authoritative key exists (a CRM record id, once a CRM is connected post-MVP), it stays authoritative. Use LLM resolution only to *link* fuzzy mentions to that key, never to override it.
**Why.** The cascade balances cost, latency, and accuracy. LLM/semantic resolution is not reproducible (the same input can resolve differently), which is unacceptable for billing/finance-grade data, so deterministic keys anchor it where they exist. The ML middle stage earns its keep only against a keyed, high-volume source, which MVP-0 does not have.
**Revisit.** Add the ML matching tier when a CRM (or other keyed, high-volume source) lands. If resolution precision is the dominant quality complaint before then, add a human-in-the-loop confirmation for low-confidence merges (it fits the owner-approval model in ED-10).

### ED-9: Claims as atomic, time-stamped facts
**Decision.** Extract atomic claims as typed edges between resolved entities: `(subject_entity, predicate, object, valid_from, ...)`. This is where propositional/atomic extraction belongs (not the embedding layer, per ED-6).
**Why.** Atomic facts are what the bi-temporal store (ED-13) versions and supersedes, and what structured intent tools (ED-18) filter over.
**Storage home.** The typed entity-to-entity relations now have a concrete storage home: the `EntityRelation` edge table (ERD §4.18), a (subject FK, predicate, object FK, valid-time, episode provenance) edge table. This is what `get_entity_history` and the §11 multi-hop traversals walk via recursive CTE, distinct from the subject-predicate-object *claim* facts in the fact store.

### ED-10: Preference and policy mining is claim extraction plus owner approval
**Decision.** Mine durable preferences and policies ("owner never discounts over 10%", "refunds within 14 days", "anything over $500 needs the owner") as high-confidence facts extracted from the owner's own communications, written with a `status` of `proposed` until the owner approves, after which agents may rely on them.
**Why.** There is no off-the-shelf "policy mining" primitive; this is ConnectAI's application of claim extraction plus the approval gate. Routing policy facts through owner approval is exactly the human-at-the-edge governor from `REFRAME` §3 Piece 3, and it makes the brain's most consequential facts trustworthy and reversible.

### ED-11: Multi-granularity summaries, recomputed on a schedule
**Decision.** Maintain summaries at three granularities: per-episode, per-entity, and per-cluster (per-customer, per-deal). Recompute touched summaries incrementally; recompute cluster/community summaries on a nightly or weekly batch. **The cluster/community summaries are an MVP-0 deliverable** (the founder kept them in scope): the nightly/weekly batch ships in v0.5, not v1.0 (see the §10 v0.5 row).
**Why.** Cluster summaries are the only globally expensive synthesis step; batching them keeps incremental ingestion cheap (ED-22). Procedural lookups and "what's the gist of this customer" answers come from these summaries rather than re-reading every episode.

---

## 5. The derived store (the brain schema)

### ED-12: One Postgres, three shapes, no second datastore at MVP
**Decision.** Hold all three knowledge shapes in a single Postgres (pgvector >= 0.8): relational fact tables (filterable), an HNSW vector index on derived-knowledge embeddings (semantic), and edge tables traversed with recursive CTEs (relationships). No dedicated vector DB and no graph DB at MVP.
**Why.** The three shapes are complementary, not competing: filters answer exact questions, vectors answer fuzzy ones, edges answer multi-hop ones. A single Postgres gives all three, matches the existing single shared Railway Postgres, and avoids operating a second system. This delivers roughly 80% of Zep/Graphiti's value (bi-temporal facts, episode-to-fact citation, incremental freshness, reversibility) with zero new infrastructure.
**Revisit.** See the scale-up triggers in §9.

### ED-13: Bi-temporal facts, invalidate-don't-delete
**Decision.** Every fact row carries two timelines: valid time (`valid_from`, `valid_to`, when it was true in the world) and transaction time (`ingested_at`, `expired_at`, when ConnectAI recorded/retracted it), plus a `supersedes_id` pointer and a `status` enum (`proposed`/`approved`/`rejected`) and `episode_id` provenance. The `status` column **ships now, defaulted** (new facts default to a sensible status rather than blocking the schema on the approval workflow). Updates **close the old row (set `valid_to`/`expired_at`) and insert a new one**, never mutate in place. Supersession is **deterministic key-match by default** on the canonical key `(workspaceId, subjectEntityId, predicate)` (per ERD): a new fact on the same key supersedes the prior value for that key. **Supersession is by valid-time INTERVAL-SPLITTING, not a blind close** of the current row: the incoming fact is inserted at its own valid-time position and the surrounding interval(s) are split around it, so a backfilled *older* fact slots *between* existing intervals rather than closing the current (newest) row. This makes out-of-order backfill correct (the async full-history backfill arrives after the recent-window slice, ED-22 / cold-start). **Invariant: at most one open interval per `(workspaceId, subjectEntityId, predicate)` key** (constraint + test). LLM contradiction detection for non-key-aligned conflicts is a fast-follow, layered on once the deterministic interval-splitting path is solid.
**Why.** This is the Zep/Graphiti bi-temporal model, implemented as plain Postgres columns. It makes "what's true now", "what was true at time T", corrections, and full audit all answerable, and reversibility is free (clear `expired_at`). No graph DB required.
**Options not taken.** Single valid-time only (loses audit); naive `updated_at` only (loses world-time and history, cannot answer "what was true then").

### ED-14: Model the three memory types explicitly
**Decision.** Represent episodic (what happened: time-stamped event rows), semantic (facts/entities/relationships: fact and entity tables plus vector index), and procedural (policies, preferences, how-to: authoritative docs with a current-version flag) as distinct shapes, and specialize retrieval per type.
**Why.** Retrieval differs by type: procedural memory wants the *authoritative current version* by exact lookup (not top-k similarity), episodic wants temporal scoping, semantic wants entity resolution. Collapsing them into one similarity index gives wrong answers for policy and time questions. Borrow the bi-temporal idea (ED-13) rather than adopting a memory framework wholesale.

### ED-15: pgvector configuration
**Decision.** Require **pgvector >= 0.8** (for iterative index scans). Use **HNSW** (not IVFFlat) for the vector index. Set `hnsw.iterative_scan = strict_order` so filtered semantic search ("semantic search within this customer's records") returns enough post-filter rows. **Pin the embedding dimension at 1024 and use the `vector` type** (1024 fits `vector` directly and is well under its 2000-dim ceiling; `halfvec` reaches 4000 if a larger model is ever pinned). Tune `maintenance_work_mem` (1GB+ for builds), `effective_cache_size` (about 75% RAM), and watch `work_mem` under concurrency. Note index builds block writes on the table.
**Why.** HNSW gives 95%+ recall out of the box, absorbs inserts without rebuilds, and a small business brain is far below the scale where IVFFlat's memory/build-time advantages matter. Pre-0.8 filtered HNSW could return fewer than `LIMIT` rows under a selective `WHERE`; iterative scan fixes that, and filtered semantic search is a core ConnectAI pattern.

---

## 6. Retrieval

### ED-16: Hybrid dense plus BM25, fused with RRF
**Decision.** Run dense (pgvector HNSW) and sparse/keyword (`tsvector`/`ts_rank`, or a Postgres BM25 extension such as ParadeDB) in parallel and fuse with **Reciprocal Rank Fusion** (`k = 60`).
**Why.** Dense misses exact tokens (IDs, SKUs, names, "PO-4471", "refund"); BM25 misses paraphrase. Hybrid is the current minimum-viable baseline and beats either alone. RRF uses only rank (not incompatible raw scores), is tuning-free, and is buildable directly in SQL.

### ED-17: Cross-encoder reranker, managed first, as a fast-follow
**Decision.** Ship **RRF fusion first** (ED-16) as the retrieval baseline; add the cross-encoder reranker as a **fast-follow** once the typed-tool retrieval is grounded and queryable. When it lands, rerank the top 50-100 fused candidates and keep the top about 10. Start with a managed reranker (Cohere or Voyage); self-host an open reranker (BGE-class) later if cost demands. Do not adopt ColBERT/ColPali late-interaction at MVP.
**Why.** Reranking gains rise sharply at about 50 candidates and plateau by 100; returning more than top-10 after rerank adds little. Late interaction (per-token embeddings) is an order of magnitude more storage and is justified for high-accuracy or visually-rich-document domains, not a text-first brain. (Flag: the "best" reranker shifts monthly; pick on ConnectAI's own eval set.)

---

## 7. Intent-based query (the core of the request)

This is the load-bearing subsystem: an agent has a reasoning intent and the system must compile it into a concrete retrieval plan over the right stores.

### ED-18: Typed function-calling retrieval tools, never free-form text-to-SQL
**Decision.** The query layer is a small library of **named, typed, validated retrieval tools**, each wrapping a hand-written, tested query with the `workspaceId` scope baked in. Examples: `semantic_search(text, filters)`, `get_entity(entity_id)`, `get_entity_history(entity_id)`, `query_facts(filters)`, `lookup_policy(topic)`, `whats_changed(since, entity_type)`, `as_of(date, query)`, `find_stale(staleKind)` (`staleKind` ∈ `COLD_LEAD` | `OVERDUE` | `UNANSWERED`). The agent's only job is intent to (tool + args). **No free-form text-to-SQL or text-to-Cypher at MVP.**
**Why (this is a security decision, not just quality).** LLM-generated SQL fails on faulty joins, aggregation mistakes, syntax errors, and **missing filters**. In a multi-tenant brain a missing filter is a cross-workspace data leak, not merely a wrong answer. Typed tools eliminate that class entirely: the query is fixed and tested, the workspace scope is enforced inside the tool, and intent-to-tool-and-args is exactly what function-calling models are trained for. This drops straight onto Stafr's existing `dispatchToolCall` pipeline; ConnectAI retrieval tools are just more typed tools on that bus.
**Revisit.** Introduce scoped, read-only text-to-SQL (with generate-then-validate and abstention, over views not base tables) only when a genuine long tail of unanticipated structured questions appears that typed tools cannot cover (see §9).

### ED-19: Routing by LLM-as-router plus complexity routing
**Decision.** Use an LLM router to select the tool(s) for an intent (handles unseen phrasings), and put a cheap complexity classifier in front so trivial single-tool intents skip the agentic loop and go straight to the tool.
**Why.** Complexity routing keeps the expensive agentic path to a minority of queries (a large latency/cost win). A pure semantic-router classifier is faster but rigid on novel phrasing; the LLM router handles the long tail of how owners actually phrase intents. (Flag: the "20-30% of queries take the agentic path" figure is vendor-reported; the real split is workload-specific.)

### ED-20: Decomposition, step budget, self-check
**Decision.** For composite intents ("cold leads who previously complained"), decompose into a tool sequence. Enforce a hard step budget (4-6 retrievals), an explicit stop condition, a faithfulness self-check of the draft against retrieved evidence before answering, and 2-3 re-retrieval attempts on a failed check before refusing.
**Why.** Naive agentic RAG without a faithfulness gate hallucinates *more* than classic RAG; gated, it hallucinates less. No step budget invites over-retrieval and loops.

### ED-21: The intent-to-mechanism mapping
**Decision.** Each canonical intent compiles to a specific mechanism behind its tool:

| Intent | Compiles to | Mechanism |
|--------|-------------|-----------|
| "Find leads that went cold" (`find_stale{COLD_LEAD}`) | `WHERE status=open AND last_contact_at < now()-Nd` | Filter (relational) |
| "This customer's full history" (`get_entity_history`) | entity -> traverse the `EntityRelation` edge table (ERD §4.18) to threads/deals/invoices via recursive CTE, time-ordered | Graph traversal (EntityRelation edge table / recursive CTE) |
| "What's the owner's refund policy" | exact lookup in procedural memory, current version | Procedural lookup |
| "What changed this week" | bi-temporal diff on `ingested_at` in window | Temporal filter (ED-23) |
| "What's overdue now" | predicate on due-date vs `now()` | Filter (relational) |
| "Customers unhappy about delivery" | hybrid semantic+BM25 over summaries, topic-filtered | Hybrid + filter |

**Why.** The agent picks the tool; the tool owns the mechanism. This is the concrete answer to "how do we make it semantic and intent-based": intents are a fixed vocabulary of typed tools, each mapped to the right store and access pattern, with composites chained.

---

## 8. Freshness and incremental updates

### ED-22: Batch/scheduled incremental synthesis, not real-time
**Decision.** Run synthesis as a scheduled incremental job on the existing Stafr cron/run-executor. Per new episode: append (lossless, instant) -> chunk + embed -> extract entities/facts -> resolve against existing entities -> invalidate superseded facts. Recompute only touched entities/facts. Recompute cluster/community summaries nightly or weekly. Never re-index the corpus.
**Why.** The cost driver is per-episode LLM extraction; batching makes it manageable. Incremental update throughput scales linearly with arrival rate, and full re-indexing (the GraphRAG failure mode) is avoided. This reuses the existing scheduled-run architecture rather than fighting it.
**Revisit.** Move specific high-value signals (a new inbound email that needs a same-minute proposal) to event-triggered synthesis if the batch cadence is too slow for the product moment, but keep bulk synthesis batched.

### ED-23: Temporal query tools over the bi-temporal store
**Decision.** Expose `whats_changed(since, entity_type)` (filter on `ingested_at` window) and `as_of(date)` (filter on `valid_from <= date < valid_to`) as typed tools (ED-18) over the bi-temporal columns (ED-13). "Overdue now" is a plain predicate on due-date vs `now()`.
**Why.** Similarity search cannot answer "what changed this week" or "what was true at the April review"; the bi-temporal columns can, with plain SQL, no graph DB.

---

## 9. Evaluation

### ED-24: RAGAS for retrieval and generation quality
**Decision.** Use RAGAS for Context Precision, Context Recall, Faithfulness, and Answer Relevancy on the semantic tools. Pin the judge model and recalibrate against 50-100 human labels periodically to catch judge drift.
**Why.** LLM-judge metrics are noisy and judges disagree; pinning plus periodic human recalibration keeps the signal trustworthy.

### ED-25: A deterministic intent-routing regression suite as the merge gate
**Decision.** Build a golden set of `(intent phrasing -> expected tool(s) + args + expected result entity ids)`, covering paraphrases of each canonical intent ("leads that went cold" / "stale opportunities" / "prospects we've gone quiet on"). Assert deterministically on tool routing (did it call `find_stale{COLD_LEAD}`?), argument extraction (`staleKind=COLD_LEAD`, `days=30`?), and result-set membership (did the known cold leads come back?). Run it on every change as the primary gate; track per-tool hit-rate to catch misrouting. Layer RAGAS on top for the semantic tools. Grow the golden set from real production intents via span tracing.
**Why.** For a typed-tool architecture, correctness is mostly "did it pick the right tool with the right filters", which is checkable exactly without a flaky LLM judge. This is the regression gate that protects the intent layer.

---

## 10. Build order, mapped to releases

The engineering decisions land across the `PRODUCT_ROADMAP.md` releases. The query-first slice (MVP-0) carries the brain schema, retrieval, typed tools, procedural memory, cold-start, and the small action path; the action-and-learning loop and preference/policy *mining* move to the next release:

| Release | Engineering decisions delivered |
|---------|-------------------------------|
| **v0.1 Foundation** | ED-1, ED-2, ED-3 (episode log + canonical model), ED-12, ED-13, ED-15 (the brain schema on Postgres + pgvector). The Phase 0 privacy posture decision settles the episode retention zone. |
| **v0.5 MVP-0 (Connected + Queryable)** | ED-5, ED-6 (segment + chunk Gmail first, then Calendar, then Slack and Granola), ED-7, ED-8, ED-9 (synthesis into entities and facts), **ED-14 (the three memory types, including procedural memory) is IN MVP-0** because policy/procedural queries are in scope: the authoritative-version store plus exact-lookup retrieval ships here. ED-16, ED-17 (hybrid retrieval + rerank: RRF-first, the cross-encoder reranker as a fast-follow), ED-18, ED-19, ED-20, ED-21 (the typed intent tools: `semantic_search`, `get_entity`, `get_entity_history`, `query_facts`, `lookup_policy`, `find_stale{COLD_LEAD|OVERDUE|UNANSWERED}`), ED-23 (the temporal/reflective tools `whats_changed` and `as_of`), ED-22 (incremental synthesis on cron, plus the light scheduled pass that produces read-only proffered insights), ED-24, ED-25 (eval gates). **ED-11 cluster/community summaries are IN MVP-0** (the founder kept them): the per-customer/per-deal summaries and their nightly/weekly recompute ship here. **The `EntityRelation` edge table (ERD §4.18) ships here** as the typed entity-to-entity store that `get_entity_history` and multi-hop traversals walk via recursive CTE. **One learning thread ships here**: an owner-confirmed policy/preference fact (the ED-10 approval surface, defaulted `proposed` until confirmed) that visibly improves the *next* draft of the same type. This is the thinnest end-to-end learning proof, not the general loop (that is v0.7). Tenancy is enforced inside the retrieval primitive itself (the `workspaceId` filter baked into the query, ED-18), grounded by the pgvector filtered-scan guarantee (ED-15) and the typed-tool boundary (ED-16). Cold start: the first grounded answer runs against a bounded recent window within minutes of connecting, with full history backfilling asynchronously and freshness/coverage surfaced. The small action path (send Gmail, create/update Calendar event) is a thin slice through the approval gate and the action ledger; no learning loop yet. Connector set: Gmail is the cheapest first proof and Calendar is the cheap action-proof target, then Slack and Granola are added as first-class API connectors to reach the GTM ingestion goal (Granola plus Slack plus Gmail). Google Drive and SharePoint are on deck via browser-use connectors (see the v0.9 row), not custom API integrations. |
| **v0.7 MVP-1 (the action and learning loop)** | The `LoopOrchestrator` (PIVOT §2.3) replaces MVP-0's light scheduled pass, ED-10 (preference and policy *mining* from the owner's communications, written `proposed` until approved), and the **general** edit-driven learning loop that writes inferred preferences back to the brain. This generalizes the single owner-confirmed learning thread already shipped in MVP-0 (v0.5 row). Builds on the MVP-0 brain and tools. |
| **v0.9 MVP-2 (browser-use)** | ED-4 only as needed (consume provider diarization if a transcript source is connected); the connector work itself is in `PIVOT` §2.4-2.5. Google Drive and SharePoint are the on-deck document stores covered here by browser-use connectors (browser agents), not custom API integrations, the concrete payoff of the API-vs-browser-use framework below. Brain pipeline is largely unchanged; a new source just produces more episodes. |
| **v1.0 Breadth** | More typed intent tools (ED-21 expanded: deferred aggregation tools `find_recurring_topic` and `find_conflicts`, reply-rate drops), the §11 scale-up triggers as they fire. (ED-11 cluster summaries already ship in v0.5, see that row; v1.0 only matures/scales them.) |

The brain pipeline is built once in v0.1/v0.5 and then mostly *fed* by new connectors; new sources add episodes, not new pipeline.

---

## 11. Scale-up triggers (do not pre-build)

Each is gated by a measured signal, not a guess:

1. **Self-host the reranker (BGE-class)** when the managed rerank API cost bites.
2. **Add a graph DB (Neo4j / FalkorDB / Kuzu)** only when multi-hop traversal dominates ("which deals touch contacts who attended meetings where X was discussed") and recursive CTEs over the edge tables get slow or unmaintainable. The MVP-0 structure this trigger watches is the `EntityRelation` edge table (ERD §4.18, shipped in v0.5): the trigger fires when recursive CTEs over *that* table degrade. Reference cost: a graph-DB dependency plus per-episode extraction latency.
3. **Introduce scoped, read-only text-to-SQL** (generate-validate-abstain, over views) only when a real long tail of unanticipated structured questions appears that typed tools cannot cover.
4. **Move to a dedicated vector DB** only when measured pgvector p95 latency or recall degrades, not on a row-count guess.
5. **Adopt ColBERT/ColPali** only when ingesting visually-rich documents (scanned forms, visually-structured PDFs).
6. **Adopt a memory framework (Graphiti, Mem0, etc.)** only if entity extraction/dedup/temporal maintenance becomes a real burden, and prefer borrowing the pattern over taking the dependency. ConnectAI already owns its runtime; full-runtime frameworks (Letta) and framework-locked memory (LangMem) constrain more than they help.

---

## 12. Open engineering decisions still needed

- **Privacy posture (Phase 0). RESOLVED** (founder 2026-06-05, superseding the 2026-05-29 derived-durable call; the binding rule is `.claude/rules/database.md` §1): **governed-raw.** ConnectAI durably stores chunked raw provider content (`Chunk.rawText`) per-workspace, encrypted at rest in a key-separated zone, retention-controlled and one-tap purgeable; `EpisodeRaw` is a transient TTL-bounded staging buffer, not the durable substrate. The §1 note reflects this. No longer open.
- **Embedding model. RESOLVED.** The **dimension is pinned at 1024** (`vector` type, ED-15), unifying the chunk embedding and `DerivedEntity.resolutionEmbedding` on one dim (no clean local Ollama model emits 1536; see `packages/inference/src/models.ts`). MVP-0 prod runs OpenAI `text-embedding-3-small` requested at 1024 dims via the inference gateway, with `mxbai-embed-large` (1024) the local dev default; both are env-overridable to any 1024-dim model.
- **Reranker vendor.** Cohere vs Voyage vs self-host. The reranker is a **fast-follow after RRF** (ED-17); decide the vendor on the §9 eval set when it lands.
- **BM25 in Postgres.** Native `tsvector`/`ts_rank` vs a dedicated extension (ParadeDB) for proper BM25. Start with `tsvector`, measure, escalate if keyword quality is the gap.
- **Contradiction-detection model.** Which model runs the bi-temporal supersession check (ED-13); cost vs accuracy. Decide in v0.5.

---

## 13. Confidence and sources

Strongly supported by current best practice: the two-layer episode/derived split, recursive chunking as default, cascading entity resolution, hybrid + RRF + rerank, bi-temporal modeling on Postgres, typed-tools-over-text-to-SQL for safety, the episodic/semantic/procedural taxonomy, and RAGAS plus a deterministic intent-routing suite for eval.

Flagged as directional (vendor-reported or fast-moving, and the recommendations do not depend on the exact numbers): all agentic-memory benchmark scores (Zep, Mem0, and others, mutually inconsistent and self-favoring), the "20-30% agentic-path" routing figure, GraphRAG accuracy claims, and any "best reranker / best embedding model" ranking. Decide those on ConnectAI's own eval set.
