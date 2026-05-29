# CoBrain: Proposed Data Model / ERD

> **Status: PROPOSED. Pre-code repo. Not yet implemented.**
> This is a forward-looking data model derived from the target architecture, aligned to `planning/SELF_IMPROVING_COMPANY_PIVOT.md` (especially § 2, the target architecture, and § 5, the data lake). It is subject to change as the loop runtime, the connector abstraction, and the privacy posture are settled in build. Nothing here is a committed schema. Treat field lists as intent, not as a migration.
>
> Date: 2026-05-29. Companion to the pivot doc (the architecture this model serves) and the reframe doc (the brain concept and the privacy posture this model encodes).

---

## 1. Scope and conventions

This document models the durable assets CoBrain owns (pivot § 2): the connection registry and its credential/session references, the two-zone data lake, the company brain (derived entities, versioned facts, and the authoritative-version procedural store behind `lookup_policy`), the insight/proposal queue and its state machine, the action ledger (which also backs the MVP-0 small action proof, the approval-gated Gmail send and Calendar event), and the learning state. It deliberately does **not** model a normalized per-vendor record mirror. The source systems stay the systems of record (pivot § 2, "Do not own"); CoBrain reads live or ingests-and-derives.

Conventions used here, kept ORM-agnostic on purpose:

- **IDs** are stable opaque identifiers (a string id per row). The diagram does not commit to a specific id strategy (cuid, uuid, etc.); that is a build decision.
- **Timestamps** are standard `createdAt` / `updatedAt` plus any domain-specific time fields named explicitly. Assume every entity carries `createdAt`; only non-obvious time fields are listed.
- **Workspace scoping.** Every row is scoped to a `workspaceId` (pivot § 2.7, per-workspace row-level scoping). The diagram shows the relationship once; assume the foreign key on every tenant-owned entity.
- **No secrets in the database.** Credential and session plaintext live in the vault (Infisical) under the `cred_<id>` convention (pivot § 2.1, § 4b). DB rows hold only a vault key plus metadata.

This is a data model, not an architecture doc. For the why and how of each abstraction, see the cross-referenced pivot sections rather than re-reading it here.

---

## 2. Privacy constraints (binding on this model)

> **Status: this section models the RECOMMENDED DEFAULT (derived-durable, raw-ephemeral), PENDING the blocking privacy-posture decision (TASK-1, `engineering.md` Q-4).** The decision gates only the episode raw-retention zone, not the vault/Gmail lift or the derived schema. If the founder instead chooses **governed-raw**, this model gains an encrypted, per-tenant, retention-bounded raw zone (replacing the ephemeral `LakeRecordRaw` posture) and the privacy rule below is formally rewritten. Until then, treat the constraints below as the working default.

The pivot's recommended posture (pivot § 5, reframe § 3) is **derived-durable, raw-ephemeral**, and this model encodes it:

- **Never persist raw customer communication content durably.** Provider message bodies, subjects, snippets, sender or participant display names, and provider message ids do not live in any durable table. They may pass through the raw zone transiently and must age out.
- **The raw zone is ephemeral / TTL.** `LakeRecordRaw` is the ingestion buffer only: object storage (or in-process synthesize-and-discard) with a TTL lifecycle policy. It is not a system of record and is not queried by the loop after synthesis.
- **The brain stores derived knowledge plus breadcrumbs.** Every durable `BrainFact` / `DerivedEntity` keeps a breadcrumb (`provider` + `externalId` + `permalink`) so an agent can re-fetch the original live instead of CoBrain storing it (pivot § 2.2, § 5).
- **The edit channel sidesteps the privacy wall.** The high-signal learning input is the owner editing their own outbound draft (`LearningSignal.editDiff`), not stored inbound content (reframe § 3, pivot § 7).
- **Audit body snapshots are redacted for customer comms.** `ActionLedgerEntry` records what was done and its outcome. For customer-communication sends it stores a redacted sentinel, not the real body.

The "governed raw retention" option (per-tenant, encrypted, retention-bounded, opt-in) is out of scope for this proposed model and would require a deliberate privacy-rule rewrite before any durable raw table is added (pivot § 5, § 11).

---

## 3. Entity-relationship diagram

```mermaid
erDiagram
    Workspace ||--o{ Connection : "owns"
    Workspace ||--o{ DerivedEntity : "owns"
    Workspace ||--o{ BrainFact : "owns"
    Workspace ||--o{ Insight : "owns"
    Workspace ||--o{ ActionLedgerEntry : "owns"
    Workspace ||--o{ BrainMutation : "owns"
    Workspace ||--o{ LearningSignal : "owns"
    Workspace ||--o{ ProceduralRecord : "owns"

    ConnectorType ||--o{ Connection : "typed by"
    Connection ||--o{ ConnectionSession : "authenticated by"
    Connection ||--o{ LakeRecordRaw : "ingests"
    Connection ||--o{ ActionLedgerEntry : "acts via"

    LakeRecordRaw }o--o{ BrainFact : "synthesized into"
    DerivedEntity ||--o{ BrainFact : "described by"
    DerivedEntity ||--o{ DerivedEntity : "supersedes"
    BrainFact ||--o{ BrainFact : "supersedes"
    ProceduralRecord ||--o{ ProceduralRecord : "supersedes"

    Insight ||--|| ProposedAction : "carries"
    ProposedAction ||--o| ActionLedgerEntry : "executes as"
    Insight ||--o{ LearningSignal : "produces"

    LearningSignal ||--o{ BrainMutation : "motivates"
    ActionLedgerEntry ||--o{ LearningSignal : "feeds outcome"
    BrainMutation }o--o{ BrainFact : "supersedes / writes"
    BrainMutation }o--o{ DerivedEntity : "supersedes / writes"
```

Notes on the diagram:

- `Connection` to `ConnectionSession` is one-to-many because re-auth (after expiry, the `ACTION_REQUIRED` lifecycle) creates a new session row; only one is active at a time.
- `BrainFact`, `DerivedEntity`, and `ProceduralRecord` self-reference via `supersedesId`: append-and-supersede, never destructive overwrite (pivot § 2.2). The chain is the version history. Supersession is deterministic key-match by default (`engineering.md` ADR-3).
- `Insight` and `ProposedAction` are modeled as a one-to-one pair (an insight always carries exactly one proposed action in the MVP). They could be merged into one table in build; they are split here to keep the state machine on the proposal explicit.
- `BrainMutation` is the owner-approved write that supersedes a fact or entity. It is the only sanctioned path to a durable brain change (pivot § 8).

---

## 4. Entities

### 4.1 Workspace

The tenant boundary. One business / owner-operator. Every other tenant-owned row carries `workspaceId`.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `name` | string | Business display name. |
| `ownerUserId` | string | The owner-operator (the human at the edge). Auth subject id. |
| `tokenBudget` | int? | Optional per-workspace inference budget (pivot § 2.6 cost governance). |
| `createdAt` | timestamp | Standard. |

### 4.2 ConnectorType (registry)

The catalog of connector implementations the loop can bind to. One interface, two mechanisms (pivot § 2.4): `API` or `BROWSER`. Adding a long-tail tool is a registry entry plus a one-time login, not a loop code change.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `key` | string | Stable connector key, e.g. `gmail`, `granola`, `quickbooks`. Unique. |
| `mechanism` | enum | `API` or `BROWSER` (pivot § 2.4, § 4a/4b). |
| `capabilities` | json | `CapabilityDescriptor`: what it can read / act on (pivot § 2.4 `capabilities()`). |
| `tosRisk` | enum | `LOW` / `MEDIUM` / `HIGH` per-connector ToS / anti-bot risk (pivot § 4b, § 11). |
| `displayName` | string | For the connections UI. |

### 4.3 Connection (registry binding)

A per-workspace binding of a workspace to a `ConnectorType` plus a credential/session reference (pivot § 2.4). The loop calls `read` / `act` against this row.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectorTypeId` | fk ConnectorType | Which connector implementation. |
| `status` | enum | Lifecycle: `NOT_CONNECTED` / `PENDING` / `READY` / `ACTION_REQUIRED` (pivot § 3 lifted pattern, § 2.5 smoke-check flip). |
| `activeSessionId` | fk ConnectionSession? | The currently valid session, if any. |
| `lastHealthCheckAt` | timestamp? | From `healthCheck()` drift / expiry detection (pivot § 2.4). |
| `config` | json | Per-connection configuration (e.g. browser-use target URL, scopes). |
| `createdAt` | timestamp | Standard. |

### 4.4 ConnectionSession (vault reference, never secrets)

The authenticated session for a connection. **Holds only a vault key and metadata, never the secret.** For `API` connectors this references OAuth tokens; for `BROWSER` connectors it references the captured `storageState` (cookies + local storage), encrypted into the vault under `cred_<id>` (pivot § 4b session capture flow; CLAUDE.md no-secrets rule).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `connectionId` | fk Connection | Parent connection. |
| `vaultKey` | string | `cred_<id>` lookup key into Infisical. **No plaintext, ever.** |
| `kind` | enum | `OAUTH_TOKEN` (API) or `BROWSER_STORAGE_STATE` (browser-use). |
| `expiresAt` | timestamp? | Drives the `ACTION_REQUIRED` re-auth prompt on expiry. |
| `revokedAt` | timestamp? | Set when superseded by a fresh session or revoked. |
| `createdAt` | timestamp | Capture time. |

### 4.5 LakeRecordRaw (ephemeral, TTL)

The raw ingestion buffer (pivot § 2.2, § 5). Object storage (or in-process synthesize-and-discard) with a TTL lifecycle. **Not durable, not a system of record, not queried by the loop after synthesis.** It exists only long enough to derive from it.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectionId` | fk Connection | Source connection. |
| `provider` | string | Source provider key (part of the breadcrumb). |
| `externalId` | string | Provider record id (breadcrumb; not retained durably elsewhere). |
| `objectRef` | string | Object-store pointer to the transient raw body. |
| `ttlExpiresAt` | timestamp | Hard TTL. Lifecycle policy deletes after this. |
| `synthesizedAt` | timestamp? | When derive consumed it; eligible for early drop. |
| `createdAt` | timestamp | Ingest time. |

### 4.6 DerivedEntity (durable, versioned, owner-approved)

A synthesized entity in the company brain: a customer, a lead, an invoice subject, a project, etc. (pivot § 2.2, § 5; reframe § 3). Versioned by append-and-supersede. Durable knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `entityKey` | string | Stable logical key across versions (the thing being described). |
| `kind` | enum | `CUSTOMER` / `LEAD` / `INVOICE` / `PROJECT` / `OTHER` (extensible). |
| `attributes` | json | Derived attributes (no raw bodies; derived knowledge only). |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. Bi-temporal status, defaulted to `APPROVED`, unused by MVP-0 query paths (mirrors `BrainFact`; `engineering.md` ADR-3, TR-3). |
| `embedding` | vector? | pgvector embedding (dimension pinned at 1536, revisable pre-launch) for hybrid retrieval (pivot § 2.2; `engineering.md` ADR-6). |
| `supersedesId` | fk DerivedEntity? | Prior version this row replaces (supersession by deterministic key-match on `entityKey` by default). Null for the first version. |
| `supersededAt` | timestamp? | Set when a newer version supersedes this row. Null = current. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` to re-fetch live (pivot § 2.2). |
| `createdAt` | timestamp | When this version was written. |

### 4.7 BrainFact (durable, versioned, supersedable, owner-approved)

The atomic unit of the company brain: a voice cue, a policy ("never discount over 10%"), a customer pattern, a decision, a preference (pivot § 5, reframe § 3). Append-and-supersede; every change is diffable and reversible (pivot § 2.2). Durable changes only ever land via an owner-approved `BrainMutation`.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `factKey` | string | Stable logical key across versions. |
| `kind` | enum | `VOICE` / `POLICY` / `PREFERENCE` / `DECISION` / `PATTERN` / `CONTEXT`. |
| `statement` | string | The derived fact in plain language (derived knowledge, not raw content). |
| `confidence` | float | Model confidence in the fact (0 to 1). |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. Bi-temporal status. Ships now defaulted to `APPROVED` and unused by MVP-0 query paths, so the MVP-1 owner-approval gate needs no migration (`engineering.md` ADR-3, TR-3). |
| `derivedEntityId` | fk DerivedEntity? | Entity this fact is about, if entity-scoped. |
| `embedding` | vector? | pgvector embedding (dimension pinned at 1536, revisable pre-launch) for hybrid retrieval (pivot § 2.2; `engineering.md` ADR-6). |
| `supersedesId` | fk BrainFact? | Prior version this row replaces (supersession by deterministic key-match on `factKey` by default). Null for the first version. |
| `supersededAt` | timestamp? | Set when superseded. Null = current. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` back to the source (pivot § 2.2). |
| `sourceRawId` | string? | Breadcrumb only to the (already-expired) raw record; not an FK to durable content. |
| `createdAt` | timestamp | When this version was written. |

### 4.8 Insight (the observation)

A candidate observation formed by the reason stage (pivot § 2.9, § 6 stage 3-4): "this lead went cold," "this invoice is 14 days overdue." Lands in the take-action feed paired with its `ProposedAction`.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `observation` | string | Plain-English observation, drafted in the owner's voice. |
| `rationale` | string | Why the loop surfaced it (the reasoning trace summary). |
| `confidence` | float | Loop confidence (0 to 1); feeds feed ranking. |
| `insightType` | string | E.g. `unanswered_email`, `overdue_invoice` (the MVP-1 single type first). |
| `relatedEntityId` | fk DerivedEntity? | The entity the insight concerns. |
| `createdAt` | timestamp | When proposed. |

### 4.9 ProposedAction (the drafted action + state machine)

The action the loop proposes alongside an insight, drafted in the owner's voice (pivot § 6 stage 4). Carries the proposal **state machine** (pivot § 6 abstractions: `pending / approved / edited / rejected / executed`). One per insight in the MVP.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `insightId` | fk Insight | Parent insight (one-to-one in MVP). |
| `connectionId` | fk Connection | The connector that would execute the action. |
| `actionType` | string | E.g. `send_email_reply`, `post_message`. |
| `draftPayload` | json | The drafted action (e.g. reply body) in the owner's voice. |
| `state` | enum | `PENDING` / `APPROVED` / `EDITED` / `REJECTED` / `EXECUTED` (see § 5). |
| `editedPayload` | json? | The owner's edited version, if they edited before approving. |
| `decidedAt` | timestamp? | When the owner approved / edited / rejected. |
| `executedAt` | timestamp? | When the action actually ran via the connector. |
| `actionLedgerEntryId` | fk ActionLedgerEntry? | The audit record, once executed. |
| `createdAt` | timestamp | When drafted. |

### 4.10 ActionLedgerEntry (the audit / outcome record)

The audit surface (pivot § 2.7): every act (API or browser), with actor, input, outcome, and, for browser-use actions, a **screenshot reference**. The lean successor to the current two-phase hash-chain audit (pivot § 3, "Audit log + hash chain: defer / simplify"). Also a learning input (the outcome). In MVP-0 this is the action ledger for the small action proof: each approved Gmail send or Calendar create/update writes one entry here on execution (`engineering.md` ADR-8, TR-9). The full general-actioning use across all connectors is MVP-1.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `connectionId` | fk Connection | Connector that executed the act. |
| `proposedActionId` | fk ProposedAction? | The approved proposal that drove this act. |
| `actor` | string | Who/what initiated (loop pass id, owner approval). |
| `actionType` | string | The act performed. |
| `inputSummary` | json | Redacted summary of the input. **No real body for customer comms** (redacted sentinel only; CLAUDE.md privacy rule). |
| `bodySnapshot` | string? | Redacted sentinel for customer-comm sends; never the real body. |
| `outcome` | enum | `SUCCESS` / `FAILED` / `PARTIAL`. |
| `outcomeDetail` | json? | Provider response metadata (non-sensitive). |
| `screenshotRef` | string? | Object-store reference to the browser-use screenshot (pivot § 2.5, § 2.7). Null for API acts. |
| `createdAt` | timestamp | When the act ran. |

### 4.11 BrainMutation (owner-approved, reversible brain change)

The only sanctioned path to a durable brain change (pivot § 8). Proposed by the learning pass, gated by owner approval, versioned, and reversible. Writing it supersedes a `BrainFact` or `DerivedEntity` (the supersede chain is the version history that makes it reversible).

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `targetKind` | enum | `BRAIN_FACT` / `DERIVED_ENTITY` / `REASONING_CONTEXT`. |
| `targetKey` | string | The `factKey` / `entityKey` (or context key) being changed. |
| `proposedChange` | json | The proposed new statement / attributes / context. |
| `state` | enum | `PROPOSED` / `APPROVED` / `REJECTED` / `APPLIED` / `REVERTED`. |
| `resultingFactId` | fk BrainFact? | The new fact version written on apply (the supersede target). |
| `resultingEntityId` | fk DerivedEntity? | The new entity version written on apply, if entity-targeted. |
| `motivatingSignalId` | fk LearningSignal? | The learning signal that motivated this mutation. |
| `decidedAt` | timestamp? | When the owner approved / rejected. |
| `appliedAt` | timestamp? | When applied (or reverted). |
| `createdAt` | timestamp | When proposed. |

### 4.12 LearningSignal (the captured approve / edit / reject + edit diff)

The supervision signal (pivot § 8, § 2.9 approve-to-learn; reframe § 3). Captures the owner's decision on a proposal, the **edit diff** (what the owner changed before approving, the high-signal channel that sidesteps the privacy wall), and the linked outcome from the ledger.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier. |
| `workspaceId` | fk Workspace | Tenant scope. |
| `insightId` | fk Insight | The insight this decision was about. |
| `proposedActionId` | fk ProposedAction | The proposal decided on. |
| `decision` | enum | `APPROVED` / `EDITED` / `REJECTED`. |
| `editDiff` | json? | Structured diff between the drafted payload and the owner's sent version (owner's own outbound edit; not stored inbound content). |
| `actionLedgerEntryId` | fk ActionLedgerEntry? | The execution outcome linked back as a signal. |
| `connectionGapSignal` | json? | Optional "no connected tool can see X; connect Y" signal (pivot § 8 piece 3). |
| `createdAt` | timestamp | When captured. |

### 4.13 ProceduralRecord (authoritative-version policy / procedure store)

The procedural memory behind `lookup_policy` (`engineering.md` ADR-1, ADR-4, TR-7). Holds the company's procedures and policies ("what is our refund policy", "how do we usually handle X") as authoritative versions: each logical procedure has exactly one current version, and prior versions are retained for reversibility. Bi-temporal like `BrainFact`: append-and-supersede, never destructive. Durable derived knowledge, not raw content.

| Field | Type | Notes |
|-------|------|-------|
| `id` | id | Stable identifier (per version row). |
| `workspaceId` | fk Workspace | Tenant scope. |
| `procedureKey` | string | Stable logical key across versions (the procedure / policy being described). |
| `title` | string | Short label, e.g. `refund_policy`, `how_we_handle_chargebacks`. |
| `statement` | string | The current procedure / policy in plain language (derived knowledge, not raw content). |
| `isCurrent` | bool | Current-version flag. Exactly one current version per `procedureKey`; `lookup_policy` resolves to it. |
| `status` | enum | `PROPOSED` / `APPROVED` / `REJECTED`. Bi-temporal status, defaulted to `APPROVED`, unused by MVP-0 query paths (mirrors `BrainFact`). |
| `supersedesId` | fk ProceduralRecord? | Prior version this row replaces (deterministic key-match on `procedureKey`). Null for the first version. |
| `supersededAt` | timestamp? | Set when a newer version supersedes this row. Null = current. |
| `breadcrumb` | json | `{ provider, externalId, permalink }` to the source the policy was derived from. |
| `createdAt` | timestamp | When this version was written. |

---

## 5. Proposal state machine

The `ProposedAction.state` field (§ 4.9) is the proposal lifecycle. It is the backend of the take-action card (pivot § 6, § 7) and the approval gate (pivot § 3). Nothing mutating executes without an owner tap.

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
| `PENDING` | Owner approves unchanged | `APPROVED` | LearningSignal `decision = APPROVED` captured. |
| `PENDING` | Owner edits then approves | `EDITED` | `editedPayload` set; LearningSignal `decision = EDITED` + `editDiff` captured. |
| `PENDING` | Owner rejects | `REJECTED` | LearningSignal `decision = REJECTED` captured. Terminal. |
| `APPROVED` / `EDITED` | Approval gate executes via connector `act()` | `EXECUTED` | ActionLedgerEntry written (with screenshot for browser-use); outcome fed to LearningSignal. Terminal. |

Notes:

- `EDITED` is modeled as a distinct state from `APPROVED` because the edit is the highest-signal learning input (pivot § 7); collapsing them would lose the distinction the learning pass needs.
- Execution is idempotent at the approval gate (pivot § 3, "resume idempotently"): a replayed approval does not double-send. A failed `act()` records a `FAILED` ledger entry; the build may add a `FAILED` proposal state or retain `APPROVED`/`EDITED` with a failed ledger entry, to be decided in build.
- The brain change that may follow (a `BrainMutation`) runs its own separate owner-approval state machine (§ 4.11), not this one. Two gates: one to send the action, one to change the brain.

---

## 6. Open items that will move this model

These follow directly from the pivot's open decisions (pivot § 5, § 11) and will reshape tables above:

- **Privacy posture (blocking, week one).** Derived-durable vs governed-raw. If governed-raw is ever chosen, a new durable encrypted raw table replaces the ephemeral `LakeRecordRaw` posture and the privacy rule is formally rewritten. This model assumes derived-durable.
- **Durable execution engine.** Inngest (recommended) vs pg-boss + explicit state machine vs Temporal (pivot § 2.3). The proposal state machine here is engine-agnostic; the loop-orchestration state (in-flight passes, schedules) is intentionally not modeled as it likely lives in the engine, not in these tables.
- **Insight/ProposedAction split.** Modeled one-to-one and split for clarity; may merge into one table in build.
- **Reasoning-context store.** `BrainMutation.targetKind = REASONING_CONTEXT` references per-workspace reasoning context (pivot § 8 item 2). Whether that context is its own table or a `BrainFact` of `kind = CONTEXT` is a build decision; this model leans on the latter.
