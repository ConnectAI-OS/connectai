# ConnectAI: Proposed Data Model / ERD

> **Status: PROPOSED. Pre-code repo. Not yet implemented.**
> This is a forward-looking data model derived from the target architecture, aligned to `planning/SELF_IMPROVING_COMPANY_PIVOT.md` (especially section 2, the target architecture, and section 5, the data lake) and to the MVP-0 spec under `planning/specs/company-brain-queryable-mvp/`. It is subject to change as the loop runtime, the connector abstraction, and the ingestion pipeline are settled in build. Nothing here is a committed schema. Treat field lists as intent, not as a migration.
>
> Date: 2026-05-29. Companion to the pivot doc (the architecture this model serves), the reframe doc (the brain concept and the privacy posture this model encodes), and `planning/specs/company-brain-queryable-mvp/engineering.md` (the MVP-scoped ADRs and TRs) plus its `INGESTION.md` (the per-source episode mapping).

---

## 1. Scope and conventions

This document models the durable assets ConnectAI owns (pivot section 2): the connection registry and its credential/session references, the two-zone ingestion model (a durable canonical `Episode` plus an ephemeral raw zone), the company brain (resolved entities, versioned facts, chunk/embedding index, summaries, and the authoritative-version procedural store behind `lookup_policy`), the insight/proposal queue and its state machine, the action ledger (which also backs the MVP-0 small action proof, the approval-gated Gmail send and Calendar event), and the learning state. It deliberately does **not** model a normalized per-vendor record mirror. The source systems stay the systems of record (pivot section 2, "Do not own"); ConnectAI ingests-and-derives, keeps durable derived knowledge plus breadcrumbs, and re-fetches the original live when needed.

Conventions used here, kept ORM-agnostic on purpose:

- **IDs** are stable opaque identifiers (a string id per row). The diagram does not commit to a specific id strategy (cuid, uuid, etc.); that is a build decision.
- **Timestamps** are standard `createdAt` / `updatedAt` plus any domain-specific time fields named explicitly. Assume every entity carries `createdAt`; only non-obvious time fields are listed.
- **Workspace scoping.** Every row is scoped to a `workspaceId` (pivot section 2.7, per-workspace row-level scoping). The diagram shows the relationship once; assume the foreign key on every tenant-owned entity.
- **No secrets in the database.** Credential and session plaintext live in the vault (Infisical) under the `cred_<id>` convention (pivot section 2.1, section 4b). DB rows hold only a vault key plus metadata.
- **Single privileged user per workspace (MVP-0).** Access is modeled as one privileged `User` per `Workspace`. Source-ACL-aware, multi-user retrieval is out of scope for MVP-0 (engineering.md SR-3); the `User` table is shaped so multi-user is an additive change, not a rewrite.

This is a data model, not an architecture doc. For the why and how of each abstraction, see the cross-referenced pivot sections and the MVP-0 `engineering.md` ADRs rather than re-reading them here.

---

## 2. Privacy constraints (binding on this model)

> **Status: RESOLVED. Posture = DERIVED-DURABLE, RAW-EPHEMERAL (founder decision, 2026-05-29).** This resolves the previously blocking Phase-0 privacy item (engineering.md Q-4, TASK-1). ConnectAI durably stores only synthesized intelligence plus breadcrumbs; raw provider bodies are transient during ingest and then dropped, and are re-fetched live when needed. The governed-raw alternative (a durable encrypted raw zone) is **not** adopted and is not modeled here.

The settled posture (pivot section 5, reframe section 3, engineering.md Q-4) is **derived-durable, raw-ephemeral**, and this model encodes it:

- **Never persist raw customer communication content durably.** Provider message bodies, subjects, snippets, sender or participant display names, and provider message ids do not live in any durable table. They may pass through the ephemeral raw zone transiently and must age out.
- **Two ingestion zones: a durable canonical `Episode` and an ephemeral `EpisodeRaw`.** The `Episode` row is durable but holds only non-sensitive normalized metadata plus a breadcrumb back to the source. The raw zone (`EpisodeRaw`) is the ingestion buffer only: object storage (or in-process synthesize-and-discard) with a TTL lifecycle policy. It is not a system of record and is not queried by the loop after synthesis.
- **The brain stores derived knowledge plus breadcrumbs.** Every durable `Episode`, `Chunk`, `BrainFact`, `EntityRelation`, `DerivedEntity`, `Summary`, and `ProceduralRecord` keeps a breadcrumb (`provider` + `externalId` + `permalink`) so an agent can re-fetch the original live instead of ConnectAI storing it (pivot section 2.2, section 5).
- **The grounding contract degrades honestly (dead breadcrumb).** The durable citation is the derived statement itself; the breadcrumb re-fetch of the live original is a best-effort enrichment, not a precondition. When a re-fetch 404s, returns changed content, or is throttled, the answer surfaces a "derived; source no longer available" state rather than silently failing or fabricating (engineering.md ADR-7; D-D3). ConnectAI never depends on the source still existing to keep an answer grounded.
- **Chunks and embeddings are derived, not raw.** A `Chunk` holds derived, synthesized text (an extracted statement, a summarized passage), never a verbatim raw provider body. Its `Embedding` is a vector over derived text.
- **The edit channel sidesteps the privacy wall.** The high-signal learning input is the owner editing their own outbound draft (`LearningSignal.editDiff`), not stored inbound content (reframe section 3, pivot section 7).
- **Audit body snapshots are redacted for customer comms.** `ActionLedgerEntry` records what was done and its outcome. For customer-communication sends it stores a redacted sentinel, not the real body.
- **The derived zone is encrypted at rest.** Because derived-durable concentrates the company's most sensitive intelligence (facts, policies, resolved entities, embeddings) into one zone, that zone and the vault are the two crown-jewel surfaces and require encryption at rest with key separation (engineering.md SR-10; D-E2).

There is no durable raw table in this model. Adopting governed-raw later would be a deliberate, separately-approved privacy-rule rewrite (pivot section 5, section 11); it is explicitly not the current posture.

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

    ConnectorType ||--o{ Connection : "typed by"
    Connection ||--o{ ConnectionSession : "authenticated by"
    Connection ||--o{ Episode : "ingests"
    Connection ||--o{ ActionLedgerEntry : "acts via"

    Episode ||--o| EpisodeRaw : "transient raw (TTL)"
    Episode ||--o{ Chunk : "chunked into"
    Episode ||--o{ BrainFact : "synthesized into"
    Episode ||--o{ Summary : "summarized as (episode grain)"

    Chunk ||--|| Embedding : "vectorized as"

    DerivedEntity ||--o{ BrainFact : "described by"
    DerivedEntity ||--o{ EntityRelation : "subject of"
    DerivedEntity ||--o{ EntityRelation : "object of"
    DerivedEntity ||--o{ Summary : "summarized as (entity grain)"
    DerivedEntity ||--o{ DerivedEntity : "supersedes"
    DerivedEntity ||--o{ DerivedEntity : "merges into"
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
- `Episode` to `EpisodeRaw` is zero-or-one: the raw row exists only transiently during ingest and is deleted by the TTL lifecycle after synthesis. A long-lived `Episode` will have no `EpisodeRaw`.
- `Chunk` to `Embedding` is one-to-one (one vector per chunk). They are split tables so the embedding model/dimension can be revised without rewriting chunk text (engineering.md ADR-6); a build may inline the vector column onto `Chunk`.
- `BrainFact`, `EntityRelation`, `DerivedEntity`, and `ProceduralRecord` self-reference via `supersedesId`: append-and-supersede, never destructive overwrite (pivot section 2.2). The chain is the version history. Supersession is **valid-time interval-splitting** on a deterministic key (for `BrainFact`, the `(workspaceId, subjectEntityId, predicate)` key): a newly-ingested fact closes the prior overlapping interval as of its own `validFrom`, and a backfilled older fact inserts *between* existing intervals rather than blindly closing the current row. The invariant is at most one open interval (`expiredAt IS NULL`) per key, which keeps `as_of`/`whats_changed` correct even when the async backfill delivers facts out of valid-time order (engineering.md ADR-3, ADR-7; D-B2).
- `DerivedEntity` also self-references via `mergedIntoEntityId`: when entity resolution merges two previously-distinct identities, the absorbed entity points at the survivor so existing `BrainFact`/`EntityRelation`/`Summary` references re-resolve instead of orphaning (INGESTION.md entity resolution; D-B5).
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

### 4.6 Episode (canonical, durable; raw zone ephemeral / TTL)

The canonical ingestion unit (engineering.md ADR-1; INGESTION.md). Every source maps to an append-only `Episode`: a Gmail thread, a Slack channel-thread, a Granola meeting transcript, a Calendar event. The `Episode` row is **durable but holds only non-sensitive normalized metadata plus a breadcrumb**; the raw provider payload lives transiently in `EpisodeRaw` (section 4.7) under the derived-durable, raw-ephemeral posture (section 2). Per-source canonical mappings are in `INGESTION.md`.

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
| `breadcrumb` | json | `{ provider, externalId, permalink }` to re-fetch the original live (pivot section 2.2; engineering.md TR-2). |
| `rawRef` | string? | Pointer to the transient `EpisodeRaw` while it exists; nulled once the raw zone ages out. |
| `synthesizedAt` | timestamp? | When synthesis last derived facts/chunks/summaries from this episode. |
| `coverageState` | enum | `RECENT_WINDOW` / `BACKFILLED` to mark cold-start window vs full-history backfill (engineering.md ADR-7). |
| `createdAt` | timestamp | Ingest time. |

### 4.7 EpisodeRaw (ephemeral, TTL, never durable)

The raw ingestion buffer (pivot section 2.2, section 5; engineering.md Q-4 resolved). Object storage (or in-process synthesize-and-discard) with a TTL lifecycle. **Not durable, not a system of record, not queried by the loop after synthesis.** It exists only long enough to derive from it, then the lifecycle policy deletes it (raw-ephemeral). Customer-comm bodies, subjects, snippets, sender/participant display names, and provider message ids may pass through here and nowhere durable (privacy section 2).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `episodeId` | fk Episode | The canonical episode this raw payload was ingested for. |
| `objectRef` | string | Object-store pointer to the transient raw body. |
| `ttlExpiresAt` | timestamp | Hard TTL. Lifecycle policy deletes after this. |
| `synthesizedAt` | timestamp? | When derive consumed it; eligible for early drop before TTL. |
| `createdAt` | timestamp | Ingest time. |

### 4.8 Chunk (durable, derived text only)

A retrievable unit of **derived** text produced by synthesis from an episode (an extracted atomic statement, a summarized passage). Never a verbatim raw provider body (privacy section 2). Chunks are the keyword/full-text side of hybrid retrieval and the anchor for embeddings (engineering.md ADR-6, ADR-2).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope; the non-optional filter the retrieval primitive enforces (engineering.md SR-2, TR-1). |
| `episodeId` | fk Episode | Source episode. |
| `derivedText` | string | Derived/synthesized text (not raw). Indexed for Postgres full-text (BM25-style) retrieval. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` back to the source for citation and live re-fetch. |
| `tokenCount` | int? | For budget accounting and chunk-size tuning. |
| `createdAt` | timestamp | When derived. |

### 4.9 Embedding (pgvector, dim 1536, HNSW)

The dense-retrieval vector for a chunk. One per chunk (split table so the embedding model/dimension is revisable without rewriting chunk text; a build may inline this as a column on `Chunk`). The dense side of hybrid retrieval, fused with keyword via RRF (engineering.md ADR-6).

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
| `breadcrumb` | json | `{ provider, externalId, permalink }` to re-fetch live (pivot section 2.2). |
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

These follow from the MVP-0 spec's remaining open items (engineering.md Open Questions) and the pivot's open decisions (pivot section 11). The privacy posture is no longer open (section 2, resolved).

- **Embedding model (non-blocking, pinned default).** The schema pins `vector(1536)` with an HNSW index (section 4.9; engineering.md ADR-6, Q-1). The specific model is a strong general embedding at 1536 dims, to be benchmarked before launch; a model change is detectable via `Embedding.model` and re-indexable without a structural migration.
- **Durable execution engine.** Inngest vs pg-boss + explicit state machine vs Temporal (pivot section 2.3). The proposal state machine here is engine-agnostic; the loop-orchestration state (in-flight passes, schedules, the re-sync cadence in INGESTION.md) is intentionally not modeled as it likely lives in the engine, not in these tables.
- **Insight/ProposedAction split.** Modeled one-to-one and split for clarity; may merge into one table in build.
- **Chunk/Embedding split vs inlined vector.** Modeled as two tables so the embedding model/dimension is revisable; a build may inline `vector` as a column on `Chunk`.
- **Post-MVP learning loop.** `LearningSignal` drives one narrow learning thread in MVP-0 (the owner-confirmed policy fact, section 4.17; D-A1). The **general** owner-approved `BrainMutation` write path (the second approval gate, on the brain itself, superseding arbitrary facts from edit diffs) is post-MVP and will add a mutation table plus its own state machine when the full learning loop lands (pivot section 8).
- **Reasoning-context store.** Per-workspace reasoning context (pivot section 8 item 2) is leaned on `BrainFact` of `kind = CONTEXT` for now; whether it becomes its own table is a build decision.
