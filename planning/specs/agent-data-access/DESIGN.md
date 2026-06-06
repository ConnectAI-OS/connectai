# Design: Generic Agent Data Access (query and synthesize over all sources)

> Status: design (brainstorm output), now landing incrementally on main. Date: 2026-06-04. Author: design session with founder.
> Next step: implementation plan (writing-plans). No em dashes (CLAUDE.md).

## Status (2026-06-05)

This design is no longer purely future / planned: it is **landing incrementally on main**, stage by
stage, not as one big-bang epic. Shipped so far:

- **Phase 1, Stage 1a (LANDED on main, #95, 2026-06-05): activity-graph edges plus role-tagged Gmail
  participants.** The `EpisodeParticipant` model, the `EpisodeParticipantRole` enum, and its
  migration landed in `packages/database/prisma/schema.prisma`. Per-person opaque participant
  handles (`hashParticipant` / `matchesIdentity`) landed in
  `packages/connections/src/connectors/privacy.ts`. The `ParticipantRef` / `ParticipantRole` types
  plus a `participants` field on `LakeRecord` landed in `packages/connectors-core/src/types.ts`.
  Gmail now emits role-tagged participants on the `LakeRecord`, and ingest persists
  `EpisodeParticipant` edges end-to-end (`brain-sinks.ts`, `ingest-gmail.ts`), idempotently
  (delete-then-`createMany` per episode). The durable-write privacy gate was extended to scan
  `EpisodeParticipant`. This realizes section 2b (the participation edge) and the Gmail row of the
  role-mapping table in section 2b for the ORIGINATOR / RECIPIENT / PARTICIPANT roles.
- **Episode-kind foundations (#72):** the connector platform added the `EpisodeKind` values
  `ISSUE_TRACKER_ITEM`, `CRM_RECORD`, `PAYMENT`, and `SUPPORT_TICKET`, broadening the `kind`
  dimension the analytics layer (section 2a) groups and filters over.

Still planned: the curated read-only views plus RLS plus least-privilege role, the `structured_query`
DSL tool plus router vocabulary, identity-label re-fetch (section 2c), and the north-star
text-to-SQL escalation. Per-stage status is tracked inline in section 6.

> **Shared substrate with the governed-raw recall plan.** The `EpisodeParticipant` activity graph
> shipped here is now ALSO the substrate the governed-raw recall plan uses for spreading-activation
> recall (see `planning/specs/prism-reframe/IMPLEMENTATION_PLAN.md` and
> `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`). The two efforts now share one activity graph
> and should coordinate stage ordering rather than fork it.

## 0. Origin

A prod query against a connected Gmail ("how many emails did I receive this year") returned the
decline "I do not have anything connected about that yet," even though the workspace had 114 Gmail
episodes, 115 embedded chunks, and 344 approved facts, last synced the same day. Root cause: the
query router has a fixed 8-tool vocabulary (`semantic_search`, `query_facts`, `get_entity`,
`get_entity_history`, `whats_changed`, `as_of`, `find_stale`, `lookup_policy`) and **none of them
counts, aggregates, ranks, or group-bys**. A counting question cannot ground, so it degrades to a
`no-grounding` decline, which the UI renders as a false "nothing connected."

The founder reframed the fix: do not add one tool per question. Design a way to **expose all the
derived data to the agent** so it can query and synthesize insights regardless of source or
question shape. This document is the resulting system design: a north star plus a phased build.

## 1. Goal and success criteria

**Goal.** Let the owner ask any reasonable question about their connected data and get a grounded
answer (or an honest "I can't"), without hand-building a tool per question type. Cover four
categories: counts and aggregates, ranking and frequency, open-ended content synthesis, and
cross-source structured filters.

**Success criteria.**
- "How many emails did I receive this year" returns a number with a coverage caveat, not "nothing
  connected."
- "Who emails me most" returns a ranked list (people labeled via live breadcrumb re-fetch, opaque
  if the re-fetch fails).
- Adding a new structured question generally requires no new code (it is expressible in the query
  layer).
- Zero cross-workspace leakage, provably, with no regression of the privacy posture (no raw
  bodies, names, or addresses become durable).
- A failed or empty query declines honestly and never claims sources are disconnected when they
  are connected.

**Binding constraints (non-negotiable).**
- Privacy rule (`.claude/rules/database.md`, GOVERNED-RAW DEFAULT, superseding the prior
  derived-durable / raw-ephemeral posture, see REFACTOR_PLAN_v3): the query layer reads the
  governed-durable substrate. Chunked raw provider content (`Chunk.rawText`) IS durable, encrypted
  at rest in the key-separated zone (database.md section 2), and display labels ARE durable under
  the section 2 participant display-label carve-out, alongside derived text, metadata, opaque
  handles, and breadcrumbs. The earlier "identity is enrichment-on-read via breadcrumb, never
  durable" framing is superseded by governed-raw.
- Multi-tenancy: every path fails closed on workspace scope.

**Relationship to the engineering roadmap.** `ENGINEERING_ROADMAP.md` ED-18 made typed tools a
**security** decision (LLM free-form SQL with a missing filter is a cross-tenant leak, not just a
wrong answer) and named the escape hatch in its "Revisit" clause and section 11 trigger 3:
"Introduce scoped, read-only text-to-SQL (generate-then-validate and abstention, over views not
base tables) only when a genuine long tail of unanticipated structured questions appears that
typed tools cannot cover." Aggregation tools (`find_recurring_topic`, `find_conflicts`) were
deferred to v1.0. This counting question is the first instance of exactly that long-tail trigger.
This design takes the sanctioned path and adds the discipline of starting bounded.

## 2. Data layer: a connector-agnostic activity graph

Principle: every privacy-safe derived signal should exist in a structured, queryable shape, not
only as embedded text. New connectors feed these same shapes; they do not add query code.

### 2a. Reuse what is already structured

- **Episode**: `provider`, `kind`, `occurredAt`, `messageCount`, `coverageState`, `participantsHash`,
  `breadcrumb`. Counts, aggregates, and time-buckets by source/time/kind are already expressible.
- **BrainFact**: bi-temporal (`validFrom`/`validTo`, `ingestedAt`/`expiredAt`), `factKey`, `kind`,
  `confidence`, `status`, `derivedEntityId`, `episodeId`, `breadcrumb`.
- **DerivedEntity** (PERSON, COMPANY, DEAL, PROJECT, TOPIC; opaque `entityKey`, `attributes`),
  **EntityEdge** (entity-to-entity, typed `kind`), **Summary**, **ProceduralRecord**, **Insight**.

Most counts, aggregates, and many cross-source filters are expressible over these today.

### 2b. New: a connector-agnostic participation edge (the real gap)

`participantsHash` is a hash of the whole participant set, not decomposed per person, so ranking
("who emails me most", "top senders") has no durable per-counterparty signal today. Model the
**activity graph**, not email: an Episode connects to participants (actors or objects) through
typed participation edges carrying a normalized, source-agnostic role.

```
EpisodeParticipant {
  workspaceId          String
  episodeId            String
  participantEntityId  String?   // resolved DerivedEntity (PERSON/COMPANY/non-person actor) when known
  participantHandle    String    // opaque per-person hash; covers the unresolved case
  role                 EpisodeParticipantRole  // normalized taxonomy (below)
  isOwnerSide          Boolean   // is this the workspace owner's own connected identity?
  rawRoleTag           String?   // optional opaque connector-native label (derived, non-PII)
  provider             String
  occurredAt           DateTime
}
```

**Normalized role taxonomy (stable, ~5 values):** `ORIGINATOR`, `RECIPIENT`, `PARTICIPANT`,
`MENTIONED`, `REACTOR`. Connectors map their native concepts into it, in the connector contract
(`@connectai/connectors-core`), so adding a source fills a mapping, not the schema:

| Connector | ORIGINATOR | RECIPIENT | PARTICIPANT | MENTIONED |
|---|---|---|---|---|
| Gmail | sender | to / cc | thread members | - |
| Calendar | organizer | - | attendees | - |
| Slack | message author | - | channel members | @mentions |
| Notion | page creator | - | editors / contributors | mentioned users |
| Granola | - | - | speakers / invitees | - |
| Linear / HubSpot | creator | assignee | deal contacts | - |

- **Direction is owner-relative, not email-specific.** `isOwnerSide` marks the owner's own
  identity. "Received by me" = owner is RECIPIENT/PARTICIPANT and not ORIGINATOR; "sent by me" =
  owner is ORIGINATOR. This replaces the email-only direction concept generically.
- **Participants are any entity, not just people.** `participantEntityId` can point at a PERSON,
  COMPANY, or a non-person actor (a Slack channel, a Notion page) where the model supports it;
  `participantHandle` (opaque) covers the unresolved case.
- **`rawRoleTag`** keeps connector nuance (for example "cc", "reviewer") as an opaque derived
  label without polluting the queryable normalized role.
- Names are never stored. The set-level `participantsHash` stays as a cheap dedupe key; this edge
  is the decomposed, rankable form.

### 2c. Identity labeling on read

A small resolver: given top-N opaque handles or entity ids, best-effort re-fetch display labels via
breadcrumbs at answer-compose time; degrade to "a contact (source no longer available)" per privacy
rule section 6. This is the one place the analytics layer touches the live source.

## 3. Query layer: staged DSL to SQL

### 3a. Phase 1 mechanism: a structured-query DSL as one tool on the existing bus

Register a single `structured_query` tool body (same pattern as the 8 existing tools, same
`dispatchQueryTool` path, same audit/ledger). Its input schema is a typed JSON query spec
(zod-validated); the router classifier vocabulary gains this one name. The agent emits the spec;
the server **deterministically compiles** it to parameterized, workspace-scoped SQL over curated
views; executes read-only; returns rows plus citations (breadcrumbs) plus the freshness/coverage
stamp; composes through the existing compose plus deterministic faithfulness gate.

Query spec (bounded but general over the analytics layer):

```
{
  source:     <allowlisted logical source = a view: episodes | participants | facts | entities | summaries | insights>,
  filters:    [{ field, op: eq|neq|gt|gte|lt|lte|in|contains, value }],   // field + op allowlisted per source
  timeRange?: { field, from?, to? },
  groupBy?:   [field],
  aggregate?: { fn: count|sum|avg|min|max, field? },
  timeBucket?: day|week|month|year,
  orderBy?:   [{ key, dir }],
  limit?:     <number, hard-capped>,
  join?:      <small set of pre-modeled safe joins: episode-participant, episode-entity via fact, entity-entity edge>
}
```

Deterministic, zod-validated, unit-testable without an LLM. Examples:
- "How many emails this year": `{ source: episodes, filters: [{ provider, eq, GMAIL }], timeRange: { field: occurredAt, from: <Jan 1> }, aggregate: { fn: count } }`.
- "Who emails me most": `{ source: participants, filters: [{ role, eq, ORIGINATOR }, { isOwnerSide, eq, false }], groupBy: [participantEntityId], aggregate: { fn: count }, orderBy: [{ key: count, dir: desc }], limit: 10 }`, then label the top-N via breadcrumb re-fetch (2c).

### 3b. North star: read-only text-to-SQL over the same views

When the DSL's join/expression long tail measurably strains (the ED-18 revisit trigger), widen the
agent's expression form from DSL to SQL, over the identical views and identical safety envelope
(section 4). The DSL stays for the cheap, deterministic common cases (complexity routing, ED-19);
SQL is the agentic escalation (ED-20 step budget plus faithfulness gate already exist). Routing and
composites are unchanged: the LLM router picks `structured_query` versus `semantic_search` versus
the precise tools, and can chain (structured_query for top entity ids, then `get_entity` or
`semantic_search` for context).

Open-ended content synthesis is unchanged: it continues to flow through the existing semantic
retrieval path (`semantic_search` over chunks plus summaries). This design adds the structured and
analytical capability alongside it; it does not replace the semantic path.

## 4. Multi-tenant safety and privacy enforcement

This reopens ED-18's security concern, so it is layered and fail-closed.

1. **Curated views only.** Both the DSL compiler and the later SQL path can reference only an
   allowlisted set of read-only views (`q_episodes`, `q_participants`, `q_facts`, `q_entities`,
   `q_summaries`, `q_insights`). The views expose only privacy-safe derived columns: no raw bodies,
   no names, no addresses. Forbidden columns are not in the view's column set, so even a maximally
   creative query cannot select one. Base tables are unreachable from this path.
2. **Row-level security on a dedicated least-privilege role.** The query path connects as a
   SELECT-only Postgres role with RLS policies keyed to a per-transaction
   `SET LOCAL app.workspace_id = <ctx.workspaceId>`. A missing or wrong `WHERE` cannot cross
   tenants: the database fails closed. This is strictly stronger than the hand-scoped raw SQL the
   codebase already trusts in `hybrid-search.ts`.
3. **Workspace is server-bound, never a model arg.** `workspaceId` comes from `ctx` into the GUC
   server-side; the tool-bus registry already bars `workspaceId` from tool schemas and strips
   unknown keys. The spec has no workspace field.
4. **Generate-validate-abstain.** Phase 1: zod plus per-source field/op allowlist (free SQL is
   impossible). North star: parse the SQL, enforce a single read-only SELECT, allowlisted views
   only, no DML/DDL or escaping functions, a mandatory LIMIT, and a `statement_timeout`. Any
   validation failure is an honest decline, never an execution.
5. **Audit on the same bus.** `structured_query` dispatches through the existing tool-bus audit and
   ledger; the query spec persists redacted (like `semantic_search`'s search phrase), never raw.

Net: RLS makes the filter unforgeable, views make forbidden columns unreachable, and
validate-abstain turns a bad query into a decline instead of a wrong or leaky answer. That is the
point-by-point answer to ED-18's "missing filter is a cross-tenant leak."

## 5. Honest-decline UX fix (the original prod bug)

Any `no-grounding` decline currently renders the fixed string "I do not have anything connected
about that yet. Connect a source..." (`apps/web/src/features/ask/AnswerView.tsx:46`), which lies
when sources are connected. Split the two states, driven by data the router already loads (per-source
freshness):

- Workspace has zero READY connections / zero durable data: "Connect a source to get started."
  (true empty state)
- Workspace has connected sources but the query did not ground: "I couldn't find that in your
  connected data." (no false "nothing connected")

Mechanism: the backend `no-grounding` decline carries a `hasConnectedSources` boolean (derived from
the freshness/connection load it already performs); `AnswerView` selects copy from that signal
instead of a blanket string. Small and decoupled, so it ships immediately as Phase 0 ahead of the
analytics work.

## 6. Phased build order

This order lands incrementally on main (one stage at a time), not as a single big-bang epic.
Stage status is recorded inline below and summarized in the Status section above.

- **Phase 0, hotfix (ships now):** honest-decline copy (section 5). Stops the embarrassing message
  regardless of the rest.
- **Phase 1, the unblock:** activity-graph data layer (`EpisodeParticipant` edge plus connector
  role-mapping in `@connectai/connectors-core`, backfilled from existing episodes where derivable)
  → curated read-only views plus RLS plus least-privilege role → the `structured_query` DSL tool
  plus router vocabulary plus compose/citations plus identity-label re-fetch plus eval golden set.
  Delivers counts, aggregates, ranking; synthesis already works via the semantic path; cross-source
  filters via the pre-modeled joins.
  - **Stage 1a (LANDED on main, #95, 2026-06-05):** the `EpisodeParticipant` activity-graph edge
    plus role-tagged Gmail participants, persisted end-to-end through ingest and covered by the
    durable-write privacy gate. See the Status section for the shipped surfaces. Remaining Phase 1
    stages (other connectors' role-mappings, curated views, RLS, the `structured_query` DSL tool,
    identity-label re-fetch, the eval golden set) land in subsequent stages on main.
- **Phase 2, coverage (separately scoped):** widen the connector backfill window so "this year"
  actually has a year of data (today only about 4 days are ingested). Independent of the query
  layer.
- **Phase 3, north star:** read-only text-to-SQL over the same views and same safety envelope,
  introduced only when the DSL long tail measurably strains it (ED-18 discipline: do not pre-build).

## 7. Testing and eval gates

- **Deterministic:** DSL-compiler unit tests (spec to expected parameterized SQL), zod schema
  tests, validator/abstain cases. All LLM-free.
- **Security:** a forged spec or foreign workspace must fail closed under RLS; view column-set
  snapshot tests assert no forbidden columns (names, addresses, raw bodies) are reachable; a
  SQL-validator rejection suite (Phase 3).
- **Intent routing (extends ED-25 golden set):** paraphrases of count/rank/aggregate questions map
  to expected `tool=structured_query` plus expected spec shape plus result-set membership against a
  seeded fixture workspace.
- **Privacy:** assert the view definitions never expose names/addresses/raw bodies (snapshot the
  view column lists).
- **Live smoke:** the four target categories run end-to-end against a seeded workspace.

## 8. Open questions to resolve in planning

- **Backfill of `EpisodeParticipant` from existing episodes:** per-person participants were not
  durably retained for already-ingested episodes (only the set hash). Decide whether Phase 1
  backfills by re-fetching via breadcrumb, populates forward-only, or re-derives from any available
  transient data. Forward-only is the safe default; re-fetch backfill is best-effort.
- **Non-person participant entities:** confirm whether Slack channels / Notion pages should be
  first-class `DerivedEntity` kinds or remain opaque handles in Phase 1.
- **RLS rollout:** introducing a dedicated role plus RLS policies touches deployment (Railway
  Postgres) and the Prisma connection model. Confirm the migration and connection-string strategy
  for the read-only role.
- **DSL join surface:** fix the exact set of pre-modeled joins shipped in Phase 1 (episode-participant
  is required for ranking; episode-entity-via-fact and entity-entity-edge enable cross-source
  filters).
