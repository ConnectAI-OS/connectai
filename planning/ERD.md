# ConnectAI: Proposed Data Model / ERD

> **Posture: GOVERNED-RAW DEFAULT (founder decision, 2026-06-05).** This ERD reflects governed-raw, which supersedes the prior DERIVED-DURABLE, RAW-EPHEMERAL posture (founder decision 2026-05-29). ConnectAI now durably stores chunked raw provider content per-workspace, encrypted at rest in a key-separated zone, with Postgres FTS and pgvector running over raw. The derived layer (BrainFact, Summary, DerivedEntity, EntityRelation/EntityEdge, ProceduralRecord) is kept as enrichment over durable raw, not the sole durable knowledge. The ephemeral `EpisodeRaw` TTL zone is removed; raw is durable in `Chunk.rawText`. The authoritative, binding rule is `.claude/rules/database.md`; the full architecture and rationale is `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`. Where any prose below still reads derived-durable or raw-ephemeral, the governed-raw rule governs.

> **Status: PROPOSED. Pre-code repo. Not yet implemented.**
> This is a forward-looking data model derived from the target architecture, aligned to `planning/SELF_IMPROVING_COMPANY_PIVOT.md` (especially section 2, the target architecture, and section 5, the data lake) and to the MVP-0 spec under `planning/specs/company-brain-queryable-mvp/`. It is subject to change as the loop runtime, the connector abstraction, and the ingestion pipeline are settled in build. Nothing here is a committed schema. Treat field lists as intent, not as a migration.
>
> Date: 2026-05-29. Companion to the pivot doc (the architecture this model serves), the reframe doc (the brain concept and the privacy posture this model encodes), and `planning/specs/company-brain-queryable-mvp/engineering.md` (the MVP-scoped ADRs and TRs) plus its `INGESTION.md` (the per-source episode mapping).

---

## 1. Scope and conventions

This document models the durable assets ConnectAI owns (pivot section 2): the connection registry and its credential/session references, the ingestion model (a durable canonical `Episode` plus durable chunked raw content in `Chunk.rawText`, encrypted at rest in the key-separated zone), the company brain (resolved entities, versioned facts, chunk/embedding index over raw, summaries, and the authoritative-version procedural store behind `lookup_policy`), the insight/proposal queue and its state machine, the action ledger (which also backs the MVP-0 small action proof, the approval-gated Gmail send and Calendar event), and the learning state. It deliberately does **not** model a normalized per-vendor record mirror. The source systems stay the systems of record (pivot section 2, "Do not own"); under governed-raw ConnectAI also keeps a governed, durable copy of the chunked raw plus breadcrumbs, so recall runs over the full substrate and grounding cites the durable chunk directly, with the breadcrumb as a best-effort link back to the live original (`.claude/rules/database.md`).

Conventions used here, kept ORM-agnostic on purpose:

- **IDs** are stable opaque identifiers (a string id per row). The diagram does not commit to a specific id strategy (cuid, uuid, etc.); that is a build decision.
- **Timestamps** are standard `createdAt` / `updatedAt` plus any domain-specific time fields named explicitly. Assume every entity carries `createdAt`; only non-obvious time fields are listed.
- **Workspace scoping.** Every row is scoped to a `workspaceId` (pivot section 2.7, per-workspace row-level scoping). The diagram shows the relationship once; assume the foreign key on every tenant-owned entity.
- **No secrets in the database.** Credential and session plaintext live in the vault (Infisical) under the `cred_<id>` convention (pivot section 2.1, section 4b). DB rows hold only a vault key plus metadata.
- **Single privileged user per workspace (MVP-0).** Access is modeled as one privileged `User` per `Workspace`. Source-ACL-aware, multi-user retrieval is out of scope for MVP-0 (engineering.md SR-3); the `User` table is shaped so multi-user is an additive change, not a rewrite.

This is a data model, not an architecture doc. For the why and how of each abstraction, see the cross-referenced pivot sections and the MVP-0 `engineering.md` ADRs rather than re-reading them here.

---

## 2. Privacy constraints (binding on this model)

> **Status: RESOLVED. Posture = GOVERNED-RAW DEFAULT (founder decision, 2026-06-05).** This supersedes the prior DERIVED-DURABLE, RAW-EPHEMERAL posture (founder decision 2026-05-29). The reversal is the deliberate, separately-approved privacy-rule change the prior posture always scoped as the path to governed-raw. ConnectAI now durably stores chunked raw provider content per-workspace, encrypted at rest in a key-separated zone; the derived layer is enrichment over that durable raw, not the sole durable knowledge. The binding rule is `.claude/rules/database.md`; the architecture and rationale is `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`.

The settled posture (`.claude/rules/database.md`; REFACTOR_PLAN_v3) is **governed-raw default**, and this model encodes it:

- **Durable raw is allowed, governed, and the default.** Chunked raw provider content (message bodies, event/notes descriptions, document bodies, transcript text) persists durably in `Chunk.rawText`, in the encrypted-at-rest key-separated zone, RLS-isolated to the owning workspace, never used as training data, retained on a configurable policy, and purgeable on owner request. This is the retrieval substrate. The trust claim is "encrypted, workspace-isolated, never trained on, retention you control, one-tap purgeable," not "we never hold your raw."
- **One durable ingestion zone: the canonical `Episode` plus durable `Chunk.rawText`.** The `Episode` row is the canonical unit with a breadcrumb; chunked raw content is stored durably on `Chunk` in the encrypted zone. The prior ephemeral `EpisodeRaw` TTL buffer is **removed** (section 4.7): raw is no longer synthesize-and-discarded, it is durable in `Chunk.rawText`.
- **Embeddings and full-text search run over raw.** Embeddings are vectors over raw chunk text (stored plaintext for ANN, a documented inversion surface, see below), and Postgres FTS indexes run over `Chunk.rawText` for lexical recall (exact invoice numbers, SKUs, error codes, names). Recall runs over the full raw substrate, not a lossy derived distillation.
- **The derived layer is enrichment, not the sole durable knowledge.** `Chunk.derivedText` (optional async distillation), `BrainFact`, `EntityRelation` / `EntityEdge` claims, `DerivedEntity`, `Summary` (including CLUSTER rollups), and `ProceduralRecord` are derived enrichment over durable raw, kept for the loop and the recall-quality layer, not the only thing ConnectAI holds.
- **The brain stores raw chunks, derived enrichment, and breadcrumbs.** Every durable `Episode`, `Chunk`, `BrainFact`, `EntityRelation`, `EntityEdge`, `DerivedEntity`, `Summary`, and `ProceduralRecord` keeps a breadcrumb (`provider` + `externalId` + `permalink`). Grounding now cites the durable chunk directly; the breadcrumb is a best-effort navigation aid back to the live original and the handle for the upstream-deleted case (pivot section 2.2; `.claude/rules/database.md` section 6).
- **The grounding contract degrades honestly (durable chunk, then breadcrumb).** The durable citation is the raw chunk itself, so an answer does not depend on the source still existing upstream. When an upstream source is later deleted, changed, or throttled, the durable chunk still grounds the answer and the breadcrumb surfaces a "source no longer available upstream" state rather than silently failing or fabricating (engineering.md ADR-7; D-D3).
- **Retention and purge are first-class.** Raw chunks (and their vectors, derived rows, edges, and ledger references) carry configurable per-workspace retention (`Chunk.expiresAt`, default proposed indefinite-with-purge), a sweep job that honors expiry with `purgedAt` tombstoning, and a hard purge endpoint (right-to-delete). Right-to-delete is a product feature, not best-effort.
- **The edit channel still feeds learning.** The high-signal learning input is the owner editing their own outbound draft (`LearningSignal.editDiff`), captured as before (reframe section 3, pivot section 7).
- **Audit references the chunk, not inline raw.** `ActionLedgerEntry` records what was done and its outcome and references the relevant `Chunk` / breadcrumb rather than duplicating raw bodies into the append-only audit. For customer-communication sends it stores a redacted sentinel in `bodySnapshot`; comms bodies live in the governed `Chunk` zone, not inline in the ledger.
- **The raw + derived zone is encrypted at rest with key separation.** The governed-raw zone (raw chunks, embeddings, facts, policies, resolved entities, edges) concentrates the company's most sensitive intelligence. That zone and the vault are the two crown-jewel surfaces and require encryption at rest with key separation from other zones (engineering.md SR-10; D-E2). Column-level envelope-per-workspace encryption on `rawText` is a documented upgrade, deferred because the plaintext ANN vectors already bound what column encryption buys.

Durable raw is the platform default for every tenant. The residual risks (embedding-inversion over plaintext vectors, breach blast radius now including raw, cross-tenant isolation, insider access, compliance/DPA posture) are documented and mitigated in `.claude/rules/database.md` section 7 and REFACTOR_PLAN_v3 section 7, not hand-waved.

---

## 3. Entity-relationship diagram

```mermaid
erDiagram
    Workspace ||--|| User : "has one privileged"
    Workspace ||--o{ Connection : "owns"
    Workspace ||--o{ Episode : "owns"
    Workspace ||--o{ DerivedEntity : "owns"
    Workspace ||--o{ BrainFact : "owns"
    Workspace ||--o{ EntityRelation : "owns"
    Workspace ||--o{ Chunk : "owns"
    Workspace ||--o{ Summary : "owns"
    Workspace ||--o{ Insight : "owns"
    Workspace ||--o{ ActionLedgerEntry : "owns"
    Workspace ||--o{ ProceduralRecord : "owns"
    Workspace ||--o{ LearningSignal : "owns"
    Workspace ||--o{ EpisodeParticipant : "owns"

    ConnectorType ||--o{ Connection : "typed by"
    Connection ||--o{ ConnectionSession : "authenticated by"
    Connection ||--o{ Episode : "ingests"
    Connection ||--o{ ActionLedgerEntry : "acts via"

    Episode ||--o{ Chunk : "chunked into (durable raw)"
    Episode ||--o{ BrainFact : "enriched into"
    Episode ||--o{ Summary : "summarized as (episode grain)"
    Episode ||--o{ EpisodeParticipant : "participated in by (activity edge)"

    Chunk ||--|| Embedding : "vectorized as"

    DerivedEntity ||--o{ BrainFact : "described by"
    DerivedEntity ||--o{ EntityRelation : "subject of"
    DerivedEntity ||--o{ EntityRelation : "object of"
    DerivedEntity ||--o{ Summary : "summarized as (entity grain)"
    DerivedEntity ||--o{ DerivedEntity : "supersedes"
    DerivedEntity ||--o{ DerivedEntity : "merges into"
    DerivedEntity ||--o{ EpisodeParticipant : "resolves participant (optional)"
    BrainFact ||--o{ BrainFact : "supersedes"
    EntityRelation ||--o{ EntityRelation : "supersedes"
    ProceduralRecord ||--o{ ProceduralRecord : "supersedes"

    Insight ||--|| ProposedAction : "carries"
    Insight ||--o| Summary : "cites (cluster grain)"
    ProposedAction ||--o| ActionLedgerEntry : "executes as"
    Insight ||--o{ LearningSignal : "produces"

    ActionLedgerEntry ||--o{ LearningSignal : "feeds outcome"
    User ||--o{ ActionLedgerEntry : "approves"
    User ||--o{ LearningSignal : "decides"
```

Notes on the diagram:

- `Workspace` to `User` is one-to-one for MVP-0 (the single privileged user, engineering.md SR-3). The relationship is drawn as a separate table, not a `Workspace` column, so multi-user is an additive change. Single-user is a **fail-closed invariant**, not just a convention: a workspace with more than one active `User` refuses retrieval until source-ACL-aware retrieval ships (engineering.md SR-3; D-E4).
- `Connection` to `ConnectionSession` is one-to-many because re-auth (after expiry, the `ACTION_REQUIRED` lifecycle) creates a new session row; only one is active at a time.
- `Episode` to `Chunk` is one-to-many: each episode is chunked (~512 tokens, overlap) and each `Chunk` durably holds its raw text in the encrypted zone (section 4.8). The prior ephemeral `EpisodeRaw` TTL row is removed under governed-raw (section 4.7); raw is durable on `Chunk`, not synthesize-and-discarded.
- `Chunk` to `Embedding` is one-to-one (one vector per chunk, now over raw text). They are split tables so the embedding model/dimension can be revised without rewriting chunk text (engineering.md ADR-6); a build may inline the vector column onto `Chunk`.
- `BrainFact`, `EntityRelation`, `DerivedEntity`, and `ProceduralRecord` self-reference via `supersedesId`: append-and-supersede, never destructive overwrite (pivot section 2.2). The chain is the version history. Supersession is **valid-time interval-splitting** on a deterministic key (for `BrainFact`, the `(workspaceId, subjectEntityId, predicate)` key): a newly-ingested fact closes the prior overlapping interval as of its own `validFrom`, and a backfilled older fact inserts *between* existing intervals rather than blindly closing the current row. The invariant is at most one open interval (`expiredAt IS NULL`) per key, which keeps `as_of`/`whats_changed` correct even when the async backfill delivers facts out of valid-time order (engineering.md ADR-3, ADR-7; D-B2).
- `DerivedEntity` also self-references via `mergedIntoEntityId`: when entity resolution merges two previously-distinct identities, the absorbed entity points at the survivor so existing `BrainFact`/`EntityRelation`/`Summary` references re-resolve instead of orphaning (INGESTION.md entity resolution; D-B5).
- `Episode` to `EpisodeParticipant` is one-to-many: one activity-graph edge per participant per episode, written at ingest from the connector's opaque `participants` list (section 4.19, landed #95). The optional `DerivedEntity` to `EpisodeParticipant` relation (via `participantEntityId`, null until resolution) bridges the activity graph into the resolved entity graph; it is the substrate the governed-raw spreading-activation re-rank traverses.
- `Summary` has a `granularity` discriminator (episode / entity / cluster) and a nullable FK to each grain's anchor; the diagram shows the three relationships it can hold one of.
- `Insight` and `ProposedAction` are modeled as a one-to-one pair (an insight always carries exactly one proposed action in the MVP). They could be merged into one table in build; they are split here to keep the state machine on the proposal explicit.
- `User` approves `ActionLedgerEntry` rows and decides `LearningSignal` rows: the approver is attributable (engineering.md SR-9).
- `LearningSignal` is captured from day one. In MVP-0 it drives exactly **one narrow learning thread** (an owner-confirmed policy/preference fact written back through the `ProceduralRecord`/`BrainFact` approval gate, surfaced as a visibly-improved next draft of the same type); the general owner-approved brain-mutation path stays post-MVP (see section 4.17; D-A1).

---

## 4. Entities

### 4.1 Workspace

The tenant boundary. One business / owner-operator. Every other tenant-owned row carries `workspaceId`.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `name` | string | Business display name. |
| `tokenBudget` | int? | Optional per-workspace inference budget (pivot section 2.6 cost governance; INGESTION.md synthesis cost controls). |
| `dailySynthesisBudget` | int? | Optional per-day synthesis token/cost ceiling for ingestion (INGESTION.md cost controls). |
| `createdAt` | timestamp | Standard. |

### 4.2 User (single privileged user for MVP-0)

The one privileged human per workspace (engineering.md SR-3): the owner-operator at the edge. For MVP-0 there is exactly one per workspace and all retrieval runs with that user's full visibility. Modeled as its own table so multi-user, source-ACL-aware access is an additive change rather than a rewrite. The auth subject id is bound at runtime from the authenticated session and is never a model-settable argument (engineering.md SR-1).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope (one privileged user per workspace at MVP-0). |
| `authSubjectId` | string | External auth subject id (e.g. Firebase uid). Unique. Bound from the verified session, never client-supplied. |
| `email` | string | Owner login email (the privileged account; not a customer-comms field). |
| `role` | enum | `OWNER` for MVP-0. Reserved for `MEMBER` / `VIEWER` post-MVP. |
| `createdAt` | timestamp | Standard. |

### 4.3 ConnectorType (registry)

The catalog of connector implementations the loop can bind to. One interface, two mechanisms (pivot section 2.4): `API` or `BROWSER`. Adding a long-tail tool is a registry entry plus a one-time login, not a loop code change. The launch set is Gmail + Google Calendar + Slack + Granola as `API` connectors; Google Drive + SharePoint are on deck as `BROWSER` connectors (INGESTION.md).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `key` | string | Stable connector key, e.g. `gmail`, `google_calendar`, `slack`, `granola`, `gdrive`. Unique. |
| `mechanism` | enum | `API` or `BROWSER` (pivot section 2.4, section 4a/4b). |
| `capabilities` | json | `CapabilityDescriptor`: what it can read / act on (pivot section 2.4 `capabilities()`). |
| `tosRisk` | enum | `LOW` / `MEDIUM` / `HIGH` per-connector ToS / anti-bot risk (pivot section 4b, section 11). |
| `displayName` | string | For the connections UI. |

### 4.4 Connection (registry binding)

A per-workspace binding of a workspace to a `ConnectorType` plus a credential/session reference (pivot section 2.4). The loop calls `read` / `act` against this row.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectorTypeId` | fk ConnectorType | Which connector implementation. |
| `status` | enum | Lifecycle: `NOT_CONNECTED` / `PENDING` / `READY` / `ACTION_REQUIRED` (pivot section 3 lifted pattern, section 2.5 smoke-check flip; engineering.md TR-6). |
| `activeSessionId` | fk ConnectionSession? | The currently valid session, if any. |
| `lastHealthCheckAt` | timestamp? | From `healthCheck()` drift / expiry detection (pivot section 2.4). |
| `lastSyncAt` | timestamp? | Completion time of the last successful re-sync; drives the "as of" freshness stamp (engineering.md TR-5, ADR-5). |
| `coverageWindowStart` | timestamp? | Oldest point synthesized so far; expands as the async backfill completes (engineering.md ADR-7; INGESTION.md cold-start). |
| `syncCursor` | json? | Per-source incremental cursor (Gmail historyId, Slack ts, Granola/Calendar sync token) for changed-only re-sync (engineering.md TR-4). |
| `config` | json | Per-connection configuration (e.g. browser-use target URL, scopes, channel allowlist). |
| `createdAt` | timestamp | Standard. |

### 4.5 ConnectionSession (vault reference, never secrets)

The authenticated session for a connection. **Holds only a vault key and metadata, never the secret.** For `API` connectors this references OAuth tokens; for `BROWSER` connectors it references the captured `storageState` (cookies + local storage), encrypted into the vault under `cred_<id>` (pivot section 4b session capture flow; CLAUDE.md no-secrets rule; engineering.md SR-6).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `connectionId` | fk Connection | Parent connection. |
| `vaultKey` | string | `cred_<id>` lookup key into Infisical. **No plaintext, ever.** |
| `kind` | enum | `OAUTH_TOKEN` (API) or `BROWSER_STORAGE_STATE` (browser-use). |
| `scopes` | json? | Granted scopes (metadata only; not the token). |
| `expiresAt` | timestamp? | Drives the `ACTION_REQUIRED` re-auth prompt on expiry. |
| `revokedAt` | timestamp? | Set when superseded by a fresh session or revoked. |
| `createdAt` | timestamp | Capture time. |

### 4.6 Episode (canonical, durable)

The canonical ingestion unit (engineering.md ADR-1; INGESTION.md). Every source maps to an append-only `Episode`: a Gmail thread, a Slack channel-thread, a Granola meeting transcript, a Calendar event. The `Episode` row is the **durable canonical unit holding normalized metadata plus a breadcrumb**; under governed-raw (section 2) the raw provider payload is chunked and stored durably on `Chunk.rawText` in the encrypted key-separated zone (section 4.8), not in a transient buffer. Per-source canonical mappings are in `INGESTION.md`.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectionId` | fk Connection | Source connection. |
| `provider` | string | Source provider key (part of the breadcrumb), e.g. `gmail`, `slack`, `granola`, `google_calendar`. |
| `externalId` | string | Provider record id for the episode (thread id, channel+thread ts, meeting id, event id). Part of the breadcrumb; not raw content. |
| `kind` | enum | `EMAIL_THREAD` / `CHAT_THREAD` / `MEETING_TRANSCRIPT` / `CALENDAR_EVENT` / `DOCUMENT` (extensible per source). |
| `occurredAt` | timestamp | Source event time (valid-time anchor for temporal queries). |
| `participantsHash` | json? | Stable hashed/opaque participant handles for entity resolution. **No display names or addresses** (privacy section 2). |
| `breadcrumb` | json | `{ provider, externalId, permalink }` to link back to the original live (pivot section 2.2; engineering.md TR-2). Navigation aid and upstream-deleted handle; grounding cites the durable chunk directly (section 2). |
| `synthesizedAt` | timestamp? | When async enrichment last derived facts/edges/summaries from this episode (best-effort, off the hot path; the durable raw chunks do not depend on it). |
| `coverageState` | enum | `RECENT_WINDOW` / `BACKFILLED` to mark cold-start window vs full-history backfill (engineering.md ADR-7). |
| `createdAt` | timestamp | Ingest time. |

### 4.7 EpisodeRaw (PLANNED FOR REMOVAL under governed-raw; still present in current code)

> **Planned for removal in the governed-raw migration, S2 (founder decision 2026-06-05). Still present in the current schema and code.** Governed-raw is the forward target: no ephemeral raw zone and no TTL synthesize-and-discard, with raw provider content durable in `Chunk.rawText` (section 4.8), in the encrypted-at-rest key-separated zone, with configurable retention and a hard purge endpoint. The actual `EpisodeRaw` model (with its `objectRef` object-store buffer and `ttlExpiresAt` TTL lifecycle) **still exists in `packages/database/prisma/schema.prisma` today**: it is removed only once the connector boundary carries durable raw end-to-end, per `IMPLEMENTATION_PLAN` stage S2. Until then this entity remains the ingestion buffer in code, while the durable-raw substrate on `Chunk` lands incrementally (`.claude/rules/database.md`; REFACTOR_PLAN_v3 sections 5, 6, 9).

On removal, EpisodeRaw's role (carrying the raw payload through ingest) folds into the durable `Chunk` entity (section 4.8): chunk-and-embed over raw on ingest, then store `Chunk.rawText` durably. Retention then moves to `Chunk` (`expiresAt`, `purgedAt`) plus a workspace-level purge endpoint, not a per-row TTL on a transient buffer. The section number is retained as a tombstone so cross-references to "section 4.7" resolve to this note whether EpisodeRaw is still present (pre-S2) or removed (post-S2).

### 4.8 Chunk (durable raw, encrypted; optional derived enrichment)

A retrievable unit of **durable raw** provider content, token-windowed from an episode (~512 tokens, overlap). Under governed-raw (section 2) `Chunk.rawText` holds the verbatim raw body in the encrypted-at-rest key-separated zone; it is the retrieval substrate. Chunks are the full-text (FTS over raw) side of hybrid retrieval and the anchor for the raw embedding (engineering.md ADR-6, ADR-2). An optional `derivedText` carries an async distillation for the loop, but it is enrichment, not the durable substrate. This entity absorbs the role of the removed `EpisodeRaw` (section 4.7) plus its retention metadata.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope; the non-optional filter the retrieval primitive enforces (engineering.md SR-2, TR-1). Every raw / vector row is RLS-scoped to its workspace. |
| `episodeId` | fk Episode | Source episode. |
| `rawText` | string | **Durable raw provider text** (token-windowed body), stored in the encrypted-at-rest key-separated zone. Indexed for Postgres full-text (FTS) retrieval over raw. The retrieval substrate. Envelope-per-workspace column encryption is a deferred upgrade (section 2). |
| `derivedText` | string? | Optional async distillation over the raw chunk, for the loop. Enrichment, not the durable substrate; null until (or unless) derived. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` back to the source. Grounding cites this chunk directly; the breadcrumb is a navigation aid and the upstream-deleted handle (section 2). |
| `tokenCount` | int? | For budget accounting and chunk-size tuning. |
| `expiresAt` | timestamp? | Configurable per-workspace retention (default proposed indefinite-with-purge). A sweep job honors expiry (section 2 retention/purge). |
| `purgedAt` | timestamp? | Tombstone set when a retention sweep or the hard purge endpoint (right-to-delete) removes this row's raw + vector. |
| `lastAccessedAt` | timestamp? | ACT-R recency signal: when this chunk was last retrieved, for the recency/frequency re-rank (REFACTOR_PLAN_v3 section 4). |
| `accessCount` | int? | ACT-R frequency signal: how often this chunk has been retrieved. |
| `createdAt` | timestamp | When ingested. |

### 4.9 Embedding (pgvector, dim 1536, HNSW)

The dense-retrieval vector for a chunk, computed **over the raw chunk text** (`Chunk.rawText`) under governed-raw (section 2). One per chunk (split table so the embedding model/dimension is revisable without rewriting chunk text; a build may inline this as a column on `Chunk`). The dense side of hybrid retrieval, fused with FTS-over-raw via RRF (engineering.md ADR-6). The vector is stored plaintext for ANN, a documented embedding-inversion surface (section 2; `.claude/rules/database.md` section 7).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope; filtered at the index query alongside the vector predicate (engineering.md SR-2, TR-1). |
| `chunkId` | fk Chunk | The chunk this vector represents (one-to-one). |
| `vector` | vector(1536) | pgvector `vector` type, **dimension pinned at 1536** (a strong general embedding, revisable pre-launch; benchmark before launch, engineering.md ADR-6, Q-1). |
| `model` | string | Embedding model id used (so a dimension/model change is detectable and re-indexable). |
| `createdAt` | timestamp | When embedded. |

> **Index:** an HNSW index on `vector` (cosine), with `workspaceId` carried into the query predicate. Requires pgvector >= 0.8 for iterative index scans (engineering.md ADR-2).

### 4.10 DerivedEntity (resolved, durable, supersedable)

A synthesized, resolved entity in the company brain: a customer, a lead, an invoice subject, a project, a person resolved across sources (e.g. a Granola speaker mapped to a Gmail correspondent) (pivot section 2.2, section 5; reframe section 3; INGESTION.md entity resolution). Resolved by deterministic keys first, then cascading resolution. Versioned by append-and-supersede, **bi-temporal** (transaction-time `ingestedAt`/`expiredAt`) so "what ConnectAI believed about this entity at time T" is answerable, not just facts (D-B3). Durable derived knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `entityKey` | string | Stable logical key across versions (the resolved thing being described). |
| `kind` | enum | `PERSON` / `CUSTOMER` / `LEAD` / `INVOICE` / `PROJECT` / `OTHER` (extensible). |
| `attributes` | json | Derived attributes (no raw bodies; derived knowledge only). |
| `resolutionEmbedding` | vector(1024)? | Persisted entity-resolution embedding (the ~1024-dim vector over the entity name/summary used for blocking/candidate generation), so incremental re-resolution and merges do not recompute it (ENGINEERING_ROADMAP.md ED-8; D-B6). Distinct from the 1536-dim retrieval embedding on `Chunk`. |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. Defaulted to `APPROVED` for entities (the confirmation gate applies to policy/procedural kinds, not entity resolution; engineering.md ADR-3). |
| `supersedesId` | fk DerivedEntity? | Prior version this row replaces (supersession by deterministic key-match on `entityKey`). Null for the first version. |
| `mergedIntoEntityId` | fk DerivedEntity? | Set when resolution merges this identity into another; the survivor's id. References to the absorbed entity re-resolve through this pointer rather than orphaning (D-B5). Null = not merged. |
| `ingestedAt` | timestamp | Transaction-time start: when ConnectAI recorded this version (D-B3). |
| `expiredAt` | timestamp? | Transaction-time end: when this version was closed by a supersession. Null = current row. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` linking to the source (navigation aid; grounding cites the durable chunk, pivot section 2.2). |
| `createdAt` | timestamp | When this version was written (typically equals `ingestedAt`). |

### 4.11 BrainFact (durable, bi-temporal, supersedable)

The atomic unit of the company brain: a voice cue, a policy ("never discount over 10%"), a customer pattern, a decision, a preference (pivot section 5, reframe section 3). **Bi-temporal** with append-and-supersede; every change is diffable and reversible (pivot section 2.2; engineering.md ADR-3). Durable derived knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `subjectEntityId` | fk DerivedEntity? | The entity the fact is about (the subject of the atomic claim, ENGINEERING_ROADMAP.md ED-9). Null for workspace-global facts. |
| `predicate` | string | The typed relation/attribute the fact asserts (e.g. `has_status`, `discount_ceiling`, `last_contacted_at`). The `(subjectEntityId, predicate)` pair is the supersession key. |
| `objectEntityId` | fk DerivedEntity? | The object entity, when the fact is an entity-to-entity claim. Null for literal-valued facts. |
| `objectLiteral` | json? | The object value when the fact is literal-valued (a string, number, date, enum). Null for entity-valued facts. |
| `factKey` | string | Deterministic supersession key, derived from `(workspaceId, subjectEntityId, predicate)`, so supersession is reproducible without LLM contradiction-detection (engineering.md ADR-3; D-B2). |
| `kind` | enum | `VOICE` / `POLICY` / `PREFERENCE` / `DECISION` / `PATTERN` / `CONTEXT`. |
| `statement` | string | The derived fact in plain language (derived knowledge, not raw content). The human-readable rendering of the `(subject, predicate, object)` triple. |
| `confidence` | float | Model confidence in the fact (0 to 1). |
| `validFrom` | timestamp | Valid-time start: when the fact became true in the world (engineering.md ADR-3). |
| `validTo` | timestamp? | Valid-time end: when it stopped being true. Null = still valid. |
| `ingestedAt` | timestamp | Transaction-time start: when ConnectAI learned it (engineering.md ADR-3). |
| `expiredAt` | timestamp? | Transaction-time end: when this row was closed by a supersession. Null = current row. |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. **`kind = POLICY` (and policy-grade preferences) default to `PROPOSED` and require owner confirmation before any query path treats them as authoritative; all other kinds default to `APPROVED`** (engineering.md ADR-3, TR-3, SR-5; D-E1). This is the brain-poisoning control: an injected or mis-synthesized policy cannot be served as authoritative without an explicit owner confirmation, and the confirmation is the MVP-0 learning thread (D-A1). |
| `derivedEntityId` | fk DerivedEntity? | Entity this fact is about, if entity-scoped (kept alongside `subjectEntityId` for back-compat; typically equal). |
| `episodeId` | fk Episode? | The source episode this fact was synthesized from (provenance). |
| `supersedesId` | fk BrainFact? | Prior version this row replaces. Supersession is valid-time interval-splitting on `factKey`: a new fact closes the prior overlapping interval as of its own `validFrom`; a backfilled older fact inserts between intervals. Invariant: at most one open interval (`expiredAt IS NULL`) per `factKey` (engineering.md ADR-3, ADR-7; D-B2). Null for the first version. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` back to the source (pivot section 2.2; engineering.md TR-2). |
| `createdAt` | timestamp | When this version was written (typically equals `ingestedAt`). |

> **On `valid_to` vs `expired_at`:** `validFrom` / `validTo` are valid-time (world truth); `ingestedAt` / `expiredAt` are transaction-time (what ConnectAI knew, when). The pair makes "what was true 3 months ago" (`as_of`) and "what changed this week" (`whats_changed`) plain SQL (engineering.md ADR-3, TR-3).

> **On single-valued facts vs multi-valued edges:** `factKey` deliberately excludes the object, so `BrainFact` predicates are **single-valued (functional)**: one current value per `(subjectEntityId, predicate)`, and a new value supersedes the old (the right semantics for `discount_ceiling`, `has_status`, `last_contacted_at`). Genuinely multi-valued relationships about one subject (a customer's many threads, a person's many meetings, multiple `tagged_with` values) are modeled as separate `EntityRelation` rows, whose `relationKey` includes the object so they coexist (section 4.18). Do not encode a multi-valued predicate as a `BrainFact`, or the one-open-interval-per-`factKey` invariant will retire the prior value instead of keeping both.

### 4.12 ProceduralRecord (authoritative-version policy / procedure store)

The procedural memory behind `lookup_policy` (engineering.md ADR-1, ADR-4, TR-7). Holds the company's procedures and policies ("what is our refund policy", "how do we usually handle X") as authoritative versions: each logical procedure has exactly one current version, and prior versions are retained for reversibility. Bi-temporal like `BrainFact`: append-and-supersede, never destructive. Durable derived knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `procedureKey` | string | Stable logical key across versions (the procedure / policy being described). |
| `title` | string | Short label, e.g. `refund_policy`, `how_we_handle_chargebacks`. |
| `statement` | string | The current procedure / policy in plain language (derived knowledge, not raw content). |
| `isCurrent` | bool | **Authoritative current-version flag, the single source of currency.** A partial unique index `(workspaceId, procedureKey) WHERE isCurrent` enforces exactly one current version per procedure even under a partial write, so `lookup_policy` always resolves to exactly one row (D-B4). |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. **Defaulted to `PROPOSED`: a procedure/policy is not authoritative until the owner confirms it.** `lookup_policy` returns only `status = APPROVED AND isCurrent`, so an injected or mis-synthesized policy is never served as authoritative (engineering.md SR-5; D-E1). Owner confirmation is the MVP-0 learning thread (D-A1). |
| `validFrom` | timestamp | Valid-time start (when the policy took effect). |
| `validTo` | timestamp? | Valid-time end. Null = still in effect. |
| `ingestedAt` | timestamp | Transaction-time start: when ConnectAI recorded this version (D-B3). |
| `expiredAt` | timestamp? | Transaction-time end: when this version was closed by a supersession. Null = current row. |
| `supersedesId` | fk ProceduralRecord? | Prior version this row replaces (valid-time interval-splitting on `procedureKey`). Null for the first version. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` to the source the policy was derived from. |
| `createdAt` | timestamp | When this version was written (typically equals `ingestedAt`). |

### 4.13 Summary (episode / entity / cluster granularity)

A multi-granularity rollup produced by synthesis (engineering.md ADR-1, TASK-6). One table with a `granularity` discriminator: an episode summary (one meeting/thread), an entity summary (everything known about one customer), or a cluster summary (a theme across many episodes/entities). Summaries are derived knowledge with breadcrumbs and are themselves chunkable/embeddable for retrieval.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `granularity` | enum | `EPISODE` / `ENTITY` / `CLUSTER`. |
| `episodeId` | fk Episode? | Set when `granularity = EPISODE`. |
| `derivedEntityId` | fk DerivedEntity? | Set when `granularity = ENTITY`. |
| `clusterKey` | string? | Set when `granularity = CLUSTER` (a stable theme/topic key). |
| `summaryText` | string | The derived summary (not raw content). |
| `breadcrumbs` | json | Array of `{ provider, externalId, permalink }` for the sources rolled up. |
| `supersededAt` | timestamp? | Summaries are recomputed on re-sync; the prior row may be closed. Null = current. |
| `createdAt` | timestamp | When computed. |

### 4.14 Insight (the observation)

A candidate observation formed by the reason stage (pivot section 2.9, section 6 stage 3-4): "this lead went cold," "this invoice is 14 days overdue." Lands in the take-action feed paired with its `ProposedAction`. In MVP-0 the proffered-insight pass is read-only (TASKS.md TASK-12); the paired action surfaces only through the small action proof (section 4.15, ADR-8).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `observation` | string | Plain-English observation, drafted in the owner's voice. |
| `rationale` | string | Why the loop surfaced it (the reasoning trace summary). |
| `confidence` | float | Loop confidence (0 to 1); feeds feed ranking. |
| `insightType` | string | E.g. `unanswered_email`, `overdue_invoice`. |
| `relatedEntityId` | fk DerivedEntity? | The entity the insight concerns. |
| `citationSummaryId` | fk Summary? | An optional cluster/entity summary the insight cites. |
| `createdAt` | timestamp | When proposed. |

### 4.15 ProposedAction (the drafted action + state machine)

The action the loop proposes alongside an insight, drafted in the owner's voice (pivot section 6 stage 4). Carries the proposal **state machine** (section 5). In MVP-0 the executable action set is the bounded two-action proof: a Gmail send and a Calendar create/update (engineering.md ADR-8, TR-9). One per insight in the MVP.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `insightId` | fk Insight | Parent insight (one-to-one in MVP). |
| `connectionId` | fk Connection | The connector that would execute the action (Gmail or Google Calendar in MVP-0). |
| `actionType` | string | E.g. `send_email_reply`, `create_calendar_event`, `update_calendar_event`. |
| `draftPayload` | json | The drafted action (e.g. reply body, event fields) in the owner's voice. |
| `state` | enum | `PENDING` / `APPROVED` / `EDITED` / `REJECTED` / `EXECUTED` (see section 5). |
| `editedPayload` | json? | The owner's edited version, if they edited before approving. |
| `approvedByUserId` | fk User? | The privileged user who approved/edited/rejected (attributable, engineering.md SR-9). |
| `decidedAt` | timestamp? | When the owner approved / edited / rejected. |
| `executedAt` | timestamp? | When the action actually ran via the connector. |
| `actionLedgerEntryId` | fk ActionLedgerEntry? | The audit record, once executed. |
| `createdAt` | timestamp | When drafted. |

### 4.16 ActionLedgerEntry (append-only, per-row integrity hash, attributable approver)

The audit / outcome record (pivot section 2.7; engineering.md SR-9, ADR-8, TR-9). **Append-only and integrity-checkable: each row carries a per-row integrity hash and an attributable approver.** Every act (in MVP-0, a Gmail send or a Calendar create/update) writes one entry on execution, with actor, redacted input, outcome, and (for future browser-use acts) a screenshot reference. Logging records action metadata and redacted references, never comms bodies (engineering.md SR-9).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectionId` | fk Connection | Connector that executed the act. |
| `proposedActionId` | fk ProposedAction? | The approved proposal that drove this act. |
| `approvedByUserId` | fk User | The privileged user who approved the act (attributable approver, engineering.md SR-9). |
| `actor` | string | What initiated execution (loop pass id) plus the approving user id; the approval is attributable. |
| `actionType` | string | The act performed. |
| `inputSummary` | json | Redacted summary of the input. **No real body for customer comms** (redacted sentinel only; CLAUDE.md privacy rule). |
| `bodySnapshot` | string? | Redacted sentinel for customer-comm sends; never the real body (engineering.md SR-9). |
| `outcome` | enum | `SUCCESS` / `FAILED` / `PARTIAL`. |
| `outcomeDetail` | json? | Provider response metadata (non-sensitive). |
| `screenshotRef` | string? | Object-store reference to a browser-use screenshot (post-MVP browser acts). Null for API acts. |
| `prevHash` | string? | Hash of the prior ledger row in the workspace chain (append-only tamper-evidence). Null for the first row. |
| `integrityHash` | string | Per-row hash over `(prevHash, workspaceId, actionType, inputSummary, outcome, approvedByUserId, createdAt)`. Makes the ledger integrity-checkable (engineering.md SR-9). |
| `createdAt` | timestamp | When the act ran (append-only; rows are never updated). |

### 4.17 LearningSignal (MVP-0: one narrow learning thread; general loop post-MVP)

> **MVP-0 status: ONE NARROW THREAD.** The signal is captured (the owner's approve / edit / reject decision on a proposal, plus the edit diff and the linked outcome). In MVP-0 it drives exactly **one** durable brain write: an owner-confirmed policy/preference fact (flipping a `ProceduralRecord`/`BrainFact` from `PROPOSED` to `APPROVED`), which then visibly improves the next draft of the same type, the thinnest proof of the self-improving loop (D-A1). The **general** owner-approved brain-mutation path (a `BrainMutation` state machine that supersedes arbitrary facts/entities from edit diffs) stays **post-MVP** (pivot section 8, reframe section 3) and is intentionally not modeled here. The `editDiff` is recorded from day one so the post-MVP learning loop has a populated source.

The supervision signal (pivot section 8, section 2.9 approve-to-learn; reframe section 3). Captures the owner's decision on a proposal, the **edit diff** (what the owner changed before approving, the high-signal channel that sidesteps the privacy wall, section 2), and the linked outcome from the ledger.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `insightId` | fk Insight | The insight this decision was about. |
| `proposedActionId` | fk ProposedAction | The proposal decided on. |
| `decidedByUserId` | fk User | The privileged user who decided (attributable). |
| `decision` | enum | `APPROVED` / `EDITED` / `REJECTED`. |
| `editDiff` | json? | Structured diff between the drafted payload and the owner's sent version (owner's own outbound edit; not stored inbound content). |
| `actionLedgerEntryId` | fk ActionLedgerEntry? | The execution outcome linked back as a signal. |
| `connectionGapSignal` | json? | Optional "no connected tool can see X; connect Y" signal (pivot section 8 piece 3). |
| `createdAt` | timestamp | When captured. |

### 4.18 EntityRelation (typed entity-to-entity edges, durable, bi-temporal)

The graph-edge layer of the brain (ENGINEERING_ROADMAP.md ED-9, ED-21; engineering.md ADR-9, ADR-2). Where `BrainFact` holds atomic claims and attributes about a single subject entity, `EntityRelation` holds the **typed entity-to-entity edges** that `get_entity_history` and other multi-hop intents traverse with recursive CTEs (a customer's threads, deals, and invoices; a person's meetings and the deals they touch). This is the third "shape" in the single-Postgres bet (filter + vector + graph); without it the recursive-CTE traversal the typed tools promise has nothing to walk (D-B1). Bi-temporal and supersedable like `BrainFact`. Durable derived knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope; the non-optional filter every traversal carries (engineering.md SR-2, TR-1; D-E6). |
| `subjectEntityId` | fk DerivedEntity | The edge's source entity. |
| `predicate` | string | The typed edge label (e.g. `participated_in`, `owns_deal`, `invoiced_for`, `reports_to`). The `(subjectEntityId, predicate, objectEntityId)` triple is the supersession key. |
| `objectEntityId` | fk DerivedEntity | The edge's target entity. |
| `relationKey` | string | Deterministic supersession key derived from `(workspaceId, subjectEntityId, predicate, objectEntityId)`. |
| `confidence` | float | Model confidence in the edge (0 to 1). |
| `validFrom` | timestamp | Valid-time start: when the relation became true in the world. |
| `validTo` | timestamp? | Valid-time end. Null = still true. |
| `ingestedAt` | timestamp | Transaction-time start (D-B3). |
| `expiredAt` | timestamp? | Transaction-time end; Null = current row. Invariant: at most one open interval per `relationKey` (D-B2). |
| `supersedesId` | fk EntityRelation? | Prior version this row replaces (valid-time interval-splitting on `relationKey`). Null for the first version. |
| `episodeId` | fk Episode? | The source episode this edge was synthesized from (provenance). |
| `breadcrumb` | json | `{ provider, externalId, permalink }` back to the source. |
| `createdAt` | timestamp | When this version was written. |

> **Traversal + tenancy:** multi-hop queries walk `EntityRelation` with recursive CTEs (engineering.md ADR-9, ADR-2). The `workspaceId` predicate is carried into every recursion step, and the per-primitive tenancy suite tests the edge-CTE traversal directly with a seeded cross-tenant near-match, not only the hybrid-search primitive (engineering.md SR-2; D-E6). This is the edge structure the section 11 graph-DB scale-up trigger refers to (ENGINEERING_ROADMAP section 11; D-F4).

> **EntityEdge promotion (governed-raw recall layer):** under governed-raw this typed entity-edge layer (referred to as `EntityEdge` in `.claude/rules/database.md` and REFACTOR_PLAN_v3) is promoted from a stub to a real **typed, weighted** edge carrying `weight`, `lastReinforcedAt`, and `kind`, with reinforce-on-use / decay-when-stale / prune-below-threshold jobs. It is the graph the prism spreading-activation re-rank walks over durable raw chunks to co-activate linked memories (REFACTOR_PLAN_v3 section 4). The weight/reinforcement fields are an additive change to the rows modeled above; the bi-temporal supersession semantics are unchanged.

### 4.19 EpisodeParticipant (connector-agnostic activity-graph edge, durable; landed #95)

The connector-agnostic **activity-graph edge**: one row per participant per `Episode`, carrying only opaque handles. Where `EntityRelation` / `EntityEdge` hold resolved entity-to-entity edges, `EpisodeParticipant` is the raw participation substrate written directly at ingest from the connector's `participants` list, before (and independent of) entity resolution. It is the edge layer the governed-raw recall plan's spreading-activation re-rank traverses to co-activate linked memories, with `participantEntityId` bridging an opaque handle to a resolved `DerivedEntity` once entity resolution links them. Landed via the agent-data-access epic, Phase 1 Stage 1a, commit `b1167b5` (#95), 2026-06-05.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `episodeId` | fk Episode | The episode this participation edge belongs to. |
| `participantHandle` | string | **Opaque one-way digest of the participant. Never a display name or email address** (privacy section 2; `.claude/rules/database.md` section 2 allowed handles). The entity-resolution and activity-graph key. |
| `participantEntityId` | fk DerivedEntity? | Optional future link to a resolved `DerivedEntity`. **Null at this stage** (written before resolution); set once entity resolution maps the handle. The bridge from the activity graph into the derived entity graph. |
| `role` | enum | `EpisodeParticipantRole`: `ORIGINATOR` / `RECIPIENT` / `PARTICIPANT` / `MENTIONED` / `REACTOR`. |
| `isOwnerSide` | bool | True when this participant is the workspace owner's own connected identity (so owner-vs-other-party queries do not need name matching). Defaults false. |
| `rawRoleTag` | string? | Opaque connector-native role label (e.g. `cc`), derived non-PII. Preserves source-specific role nuance the normalized `role` enum flattens. |
| `provider` | string | Source provider key (e.g. `gmail`, `slack`), part of the activity-graph provenance. |
| `occurredAt` | timestamp | Mirrors the parent `Episode.occurredAt`, denormalized so activity-graph queries can rank/filter participants by time without joining `Episode`. |
| `createdAt` | timestamp | When the edge was written (ingest time). |

> **Privacy (binding):** `EpisodeParticipant` stores **opaque handles only**, never display names or email addresses, governed by `.claude/rules/database.md` (the allowed stable-hashed/opaque-handle rule). It is the connector-agnostic activity-graph edge the `LakeRecord` connector contract feeds via `participants: ParticipantRef[]` (opaque handles), so adding a source is a connector mapping, not a schema change. The spreading-activation traversal in the governed-raw recall plan walks these edges (and, via `participantEntityId`, into `DerivedEntity`) to co-activate linked raw chunks.

> **Indexes:** `@@index([workspaceId])`, `@@index([workspaceId, role, participantHandle])` (the activity-graph lookup: who participated, in what role, scoped to the tenant), and `@@index([episodeId])` (all participants of an episode).

---

## 5. Proposal state machine

The `ProposedAction.state` field (section 4.15) is the proposal lifecycle. It is the backend of the take-action card (pivot section 6, section 7) and the approval gate (pivot section 3; engineering.md SR-4). Nothing mutating executes without an owner tap, and the gate is enforced server-side, never only in the UI (engineering.md SR-4).

```mermaid
stateDiagram-v2
    [*] --> PENDING : loop proposes (insight + drafted action)
    PENDING --> APPROVED : owner approves as-is
    PENDING --> EDITED : owner edits then approves
    PENDING --> REJECTED : owner rejects
    APPROVED --> EXECUTED : approval gate -> connector.act() succeeds
    EDITED --> EXECUTED : approval gate -> connector.act() succeeds (edited payload)
    REJECTED --> [*]
    EXECUTED --> [*]
```

State-transition table:

| From | Event | To | Side effects |
|------|-------|----|--------------|
| (start) | Loop reason/propose pass drafts the action | `PENDING` | Insight + ProposedAction created, lands in feed. |
| `PENDING` | Owner approves unchanged | `APPROVED` | `approvedByUserId` set; LearningSignal `decision = APPROVED` captured (drives the one MVP-0 policy-confirmation thread, section 4.17). |
| `PENDING` | Owner edits then approves | `EDITED` | `editedPayload` set; LearningSignal `decision = EDITED` + `editDiff` captured (drives the one MVP-0 policy-confirmation thread, section 4.17). |
| `PENDING` | Owner rejects | `REJECTED` | LearningSignal `decision = REJECTED` captured (section 4.17). Terminal. |
| `APPROVED` / `EDITED` | Approval gate executes via connector `act()` | `EXECUTED` | ActionLedgerEntry written (append-only, integrity-hashed, attributable approver; screenshot for future browser-use); outcome fed to LearningSignal. Terminal. |

Notes:

- `EDITED` is modeled as a distinct state from `APPROVED` because the edit is the highest-signal learning input (pivot section 7); collapsing them would lose the distinction the post-MVP learning pass needs.
- Execution is idempotent at the approval gate (pivot section 3, "resume idempotently"): a replayed approval does not double-send. A failed `act()` records a `FAILED` ledger entry; the build may add a `FAILED` proposal state or retain `APPROVED`/`EDITED` with a failed ledger entry, to be decided in build.
- The brain change that may follow runs through one of two paths. In MVP-0, the single owner-confirmed-policy thread writes the brain (a `ProceduralRecord`/`BrainFact` flips `PROPOSED` to `APPROVED`, section 4.17, D-A1). The **general** `BrainMutation` state machine (superseding arbitrary facts/entities from edit diffs) runs its own separate owner-approval gate **post-MVP**, not this one.

---

## 6. Open items that will move this model

These follow from the MVP-0 spec's remaining open items (engineering.md Open Questions) and the pivot's open decisions (pivot section 11). The privacy posture is no longer open (section 2, resolved to governed-raw default, 2026-06-05).

- **Embedding model (non-blocking, pinned default).** The schema pins `vector(1536)` with an HNSW index (section 4.9; engineering.md ADR-6, Q-1). The specific model is a strong general embedding at 1536 dims, to be benchmarked before launch; a model change is detectable via `Embedding.model` and re-indexable without a structural migration.
- **Durable execution engine.** Inngest vs pg-boss + explicit state machine vs Temporal (pivot section 2.3). The proposal state machine here is engine-agnostic; the loop-orchestration state (in-flight passes, schedules, the re-sync cadence in INGESTION.md) is intentionally not modeled as it likely lives in the engine, not in these tables.
- **Insight/ProposedAction split.** Modeled one-to-one and split for clarity; may merge into one table in build.
- **Chunk/Embedding split vs inlined vector.** Modeled as two tables so the embedding model/dimension is revisable; a build may inline `vector` as a column on `Chunk`.
- **Retention default and purge granularity (governed-raw).** The `Chunk.expiresAt` / `purgedAt` retention metadata (section 4.8) is modeled; the default policy (proposed indefinite-with-purge), the sweep cadence, and the exact hard-purge endpoint scope (which derived rows, edges, vectors, and ledger references it cascades) are build decisions (`.claude/rules/database.md` section 3; REFACTOR_PLAN_v3 section 6). Envelope-per-workspace column encryption on `rawText` is a deferred upgrade, not modeled as a column here.
- **Post-MVP learning loop.** `LearningSignal` drives one narrow learning thread in MVP-0 (the owner-confirmed policy fact, section 4.17; D-A1). The **general** owner-approved `BrainMutation` write path (the second approval gate, on the brain itself, superseding arbitrary facts from edit diffs) is post-MVP and will add a mutation table plus its own state machine when the full learning loop lands (pivot section 8).
- **Reasoning-context store.** Per-workspace reasoning context (pivot section 8 item 2) is leaned on `BrainFact` of `kind = CONTEXT` for now; whether it becomes its own table is a build decision.
