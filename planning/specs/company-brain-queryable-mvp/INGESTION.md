# Ingestion Design: ConnectAI MVP-0, per-source episode mapping and re-sync

> **Status: PROPOSED. Pre-code. Companion to `engineering.md` (the MVP-0 ADRs and TRs) and `../../ERD.md` (the canonical `Episode` model and the derived brain).** Nothing here is committed. Treat mappings as intent.
>
> Date: 2026-05-29.

> **SUPERSEDING POSTURE (founder decision, 2026-06-05): GOVERNED-RAW DEFAULT.** This document now reflects governed-raw, superseding the prior DERIVED-DURABLE, RAW-EPHEMERAL posture (2026-05-29) wherever the two conflict. ConnectAI durably stores chunked raw provider content per-workspace, encrypted at rest in a key-separated zone, with Postgres FTS plus pgvector over raw. The `EpisodeRaw` ephemeral TTL zone is removed: raw lives durably in `Chunk.rawText`. The derived layer is enrichment over durable raw, not the sole durable knowledge, and per-episode LLM synthesis (entity resolution, EntityEdge, fact distillation) moves off the ingest hot path (async). The authoritative rule is `.claude/rules/database.md` (binding); the full rationale and architecture is `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`.

This document is the per-source ingestion design for MVP-0. It specifies how each connected source maps onto the canonical `Episode` (ERD.md section 4.6), what is retained durably (chunked raw plus additive derived enrichment) under the governed-raw posture, the scheduled re-sync cadence, and the cold-start behavior that delivers a first grounded answer within minutes. It closes with the synthesis cost controls that bound spend across all sources.

---

## 1. Settled context this design assumes

- **Privacy posture (RESOLVED): governed-raw default** (founder, 2026-06-05; `.claude/rules/database.md` binding; `planning/specs/prism-reframe/REFACTOR_PLAN_v3.md`; supersedes the 2026-05-29 derived-durable/raw-ephemeral posture). Durably store chunked raw provider content (`Chunk.rawText`) per-workspace, encrypted at rest in a key-separated zone, with Postgres FTS plus pgvector embeddings computed over raw. The derived layer (facts, summaries, resolved entities, edges) is additive enrichment over durable raw, not the sole durable knowledge. Raw is no longer dropped; the source systems remain the systems of record, and ConnectAI keeps a governed durable copy of the chunked raw for maximum recall.
- **Single privileged user per workspace** (engineering.md SR-3). All retrieval runs with that one user's visibility; source-ACL-aware multi-user retrieval is post-MVP. This shapes the Slack design (DMs/private channels, section 3).
- **Launch ingestion set: Gmail + Slack + Granola as first-class API connectors** (the GTM goal), with Google Calendar as the second source built immediately after Gmail. **Build order: Gmail + Calendar first, then Slack, then Granola.** Google Drive + SharePoint are on deck via browser-use connectors, post-MVP-0 (engineering.md Q-3; TASKS.md TASK-19, TASK-20).
- **Durable chunked-raw ingestion** (engineering.md ADR-1; ERD.md section 4.6; `.claude/rules/database.md` section 2): every source maps to a durable canonical `Episode` (non-sensitive metadata + breadcrumb), and its raw payload is chunked into durable `Chunk.rawText` rows in the encrypted, key-separated zone, with embeddings over raw and FTS over raw. The transient `EpisodeRaw` TTL zone is removed: raw is durable, not dropped.
- **Scheduled re-sync, not real-time** (engineering.md ADR-5). The brain serves data as of the last completed sync, with freshness and coverage exposed.
- **Cold-start: bounded recent window first, async backfill** (engineering.md ADR-7). First grounded answer within minutes against a recent window; full history fills in behind it.
- **Ingest (chunk + embed over raw) on the hot path; synthesis shared and async.** Every source's raw flows through one chunk-and-embed-over-raw pass on the hot path (durable `Chunk.rawText` + embeddings + FTS), then through one shared async enrichment pipeline off the hot path (entity resolution, EntityEdge, atomic bi-temporal facts, summaries, optional `Chunk.derivedText` distillation). A new source produces more episodes and chunks, not a new pipeline (TASKS.md TASK-6). Moving the blocking per-episode LLM synthesis off the hot path is what lets the initial backfill window be embed-bound, not LLM-bound.

---

## 2. Ingestion pipeline shape (shared across sources)

Each source connector does the same five steps; only the read-shape differs.

1. **Read** the source via the connector (`API` for MVP-0 sources), bounded by the sync cursor (incremental) or the cold-start window (first sync).
2. **Map** each source unit to a canonical `Episode` row (durable, non-sensitive metadata + breadcrumb).
3. **Chunk + embed over raw (hot path).** Token-window the raw payload into durable `Chunk.rawText` rows in the encrypted, key-separated zone, compute embeddings over the raw chunk text (pgvector), and index the raw chunks for Postgres FTS (ERD.md section 4.6; `.claude/rules/database.md` section 2). This is the retrieval substrate and is the only blocking work on the ingest path.
4. **Retain durable raw; enrich async (off the hot path).** Raw chunks are retained durably (no TTL, no drop). A shared async enrichment pipeline then runs entity resolution, EntityEdge synthesis, atomic bi-temporal facts, summaries, and optional `Chunk.derivedText` distillation (ERD.md sections 4.8 to 4.13), additively over the durable raw. Blocking per-episode LLM synthesis is off the hot path so the cold-start backfill window is embed-bound, not LLM-bound.
5. **Advance** the sync cursor (`Connection.syncCursor`) and stamp `Connection.lastSyncAt` plus `Connection.coverageWindowStart`.

What is retained durably (all sources): chunked raw provider content (`Chunk.rawText`) in the encrypted, key-separated zone, with embeddings over raw and FTS over raw as the retrieval substrate, plus a breadcrumb on every `Episode` and `Chunk`. Layered additively over that raw, the async enrichment produces atomic bi-temporal `BrainFact` rows, resolved `DerivedEntity` rows and `EntityEdge` links, `Summary` rows (episode/entity/cluster), optional `Chunk.derivedText`, and `ProceduralRecord` rows where a policy/procedure is stated. Nothing is dropped after synthesis: raw is durable. Secrets remain vault-only, and durable raw is governed (encrypted at rest, RLS-isolated per workspace, retention-configurable, purgeable) per `.claude/rules/database.md` (binding).

---

## 3. Per-source design

### 3.1 Gmail (build first)

**Connector:** lifted from the predecessor substrate (OAuth, token refresh, read, send, watch); engineering.md TASK-3, Approach.

**Canonical Episode mapping.** One Gmail **thread** maps to one `Episode` of `kind = EMAIL_THREAD`. The thread is the unit, not the individual message: a thread is the conversational episode, and threading it keeps a reply in context with what it answers.
- `externalId` = Gmail thread id (`gmail.threadId`).
- `occurredAt` = latest message time in the thread (valid-time anchor); the synthesis pass also records per-message times into facts for finer temporal queries.
- `participantsHash` = stable hashed handles of the thread participants (for entity resolution), never display names or addresses.
- `breadcrumb` = `{ provider: "gmail", externalId: threadId, permalink: gmail-thread-url }`.

**Threading.** Messages are grouped by Gmail's `threadId`; replies, forwards, and quoted history within a thread fold into the one episode. A new message on an existing thread re-opens that episode for incremental synthesis (it does not create a new episode), so the brain sees the conversation evolve.

**Raw retained, enrichment additive.** Retained durably: chunked raw message content (`Chunk.rawText`) in the encrypted zone, with embeddings over raw and FTS over raw (exact invoice numbers, addresses, names recall lexically). Layered over that async: who corresponds with whom (resolved into `DerivedEntity` of `kind = PERSON` / `CUSTOMER` / `LEAD` plus `EntityEdge` links), the substance of the exchange as atomic facts and an episode summary, any stated policy ("our refund window is 30 days") into a `ProceduralRecord`, and optional `Chunk.derivedText`. Raw is no longer dropped after synthesis; the breadcrumb still permits a live re-fetch for navigation and the upstream-deleted case.

**Send action (MVP-0 small action proof).** Gmail send is one of the two bounded actions (engineering.md ADR-8, TR-9; ERD.md section 4.15). A drafted reply is approval-gated, executed via the connector's send on approval, and written append-only to the action ledger with a redacted body sentinel (never the real body) and an attributable approver (ERD.md section 4.16; SR-9).

**Re-sync cadence.** Scheduled incremental re-sync (engineering.md ADR-5, TR-4) using Gmail's `historyId` as the `syncCursor`: each tick fetches only the history delta since the last cursor, touching only changed threads. Default cadence is a frequent poll for the recent window (for example every 15 minutes) and a less frequent full-coverage reconcile (for example daily) to catch any history gaps. Cadence is a tunable, not a contract.

**Cold-start.** On connect, ingest and synthesize a bounded recent window first (for example the last N days of threads), compute the first grounded answer against that window within minutes (engineering.md ADR-7, TR-8), then backfill the full accessible mailbox asynchronously. `Connection.coverageWindowStart` records how far back the brain has synthesized; the UI surfaces both freshness (`lastSyncAt`) and coverage (the window so far), expanding as the backfill completes.

### 3.2 Google Calendar (build first, alongside Gmail)

**Connector:** new API connector (OAuth, refresh, read events, create/update event); engineering.md TASK-16. Also the connector the small action path writes events through.

**Canonical Episode mapping.** One calendar **event** maps to one `Episode` of `kind = CALENDAR_EVENT`.
- `externalId` = the event id.
- `occurredAt` = the event start time (valid-time anchor).
- `participantsHash` = hashed attendee handles, never display names or addresses.
- `breadcrumb` = `{ provider: "google_calendar", externalId: eventId, permalink: event-html-link }`.

**Raw retained, enrichment additive.** Retained durably: chunked raw event content (descriptions/notes bodies) as `Chunk.rawText` in the encrypted zone, with embeddings and FTS over raw. Layered over that async: meetings as episodes (who met, when, recurring patterns), attendees resolved into `DerivedEntity` rows and `EntityEdge` links (and cross-resolved with Gmail correspondents and Granola speakers, section 4), and a short episode summary. Raw event descriptions/notes are no longer dropped; the breadcrumb remains for live re-fetch.

**Create/update action target (MVP-0 small action proof).** Calendar create/update is the second of the two bounded actions (engineering.md ADR-8, TR-9). A drafted event (create or update) is approval-gated, executed on approval, and written append-only to the action ledger with an attributable approver.

**Re-sync cadence.** Scheduled incremental re-sync using Calendar's sync token as the `syncCursor` (changed-events-only delta). Default cadence aligns with Gmail (frequent recent poll, daily reconcile).

**Cold-start.** Bounded recent window first (upcoming plus recent past events), first answer within minutes, then backfill older history asynchronously, surfacing freshness and coverage like Gmail.

### 3.3 Slack (build second)

**Connector:** new API connector (OAuth, token refresh, read messages and threads); engineering.md TASK-19. Reuses the shared ingestion and synthesis pipeline.

**Canonical Episode mapping.** A Slack **channel thread** maps to one `Episode` of `kind = CHAT_THREAD`; a non-threaded channel run of messages is bucketed into a time-windowed episode so the channel does not become one unbounded episode.
- `externalId` = `channelId + ":" + threadTs` (or `channelId + ":" + windowStartTs` for non-threaded buckets).
- `occurredAt` = the thread's latest message ts (valid-time anchor).
- `participantsHash` = hashed member handles, never display names.
- `breadcrumb` = `{ provider: "slack", externalId, permalink: slack-archive-link }`.

**Threading.** Slack's `thread_ts` groups a reply chain into one episode (the same thread-as-episode model as Gmail). A new reply on an existing thread re-opens that episode for incremental synthesis.

**DMs and private channels under the single-user boundary (SR-3).** MVP-0 assumes a single privileged user per workspace and is not source-ACL-aware (engineering.md SR-3). Ingestion is therefore scoped to what that one privileged user is entitled to see, and only that. The default launch scope is **public channels the user belongs to**; DMs and private channels are **opt-in per connection** (via `Connection.config` channel/scope allowlist) and, when included, are ingested under that single user's own access only. Because there is no per-recipient ACL filtering at retrieval yet, the system must never blend another member's private visibility into the one user's answers; multi-user, ACL-aware ingestion of DMs/private channels is gated behind source-ACL-aware retrieval (SR-3) and is post-MVP. As with every source, raw message content is retained durably as chunked `Chunk.rawText` in the encrypted, workspace-RLS-isolated zone (not dropped), with derived enrichment plus breadcrumbs layered over it.

**Raw retained, enrichment additive.** Retained durably: chunked raw message text as `Chunk.rawText` in the encrypted zone, with embeddings and FTS over raw. Layered over that async: decisions, commitments, and patterns stated in channels as atomic facts; people resolved into `DerivedEntity` rows and `EntityEdge` links, cross-resolved with email/calendar/meeting identities (section 4); stated policies into `ProceduralRecord`; channel/topic cluster summaries. Raw message text is no longer dropped; the breadcrumb remains for live re-fetch.

**Re-sync cadence.** Scheduled incremental re-sync using each channel's latest ingested `ts` as the per-channel `syncCursor`, fetching only newer messages. Default cadence matches the recent-poll / daily-reconcile pattern; high-traffic channels can carry a tighter poll via `Connection.config`.

**Cold-start.** Bounded recent window first (recent messages in the in-scope channels), first answer within minutes, then backfill older channel history asynchronously, surfacing freshness and coverage.

### 3.4 Granola (build third)

**Connector:** new API connector (auth plus token refresh, read speaker-attributed meeting transcripts); engineering.md TASK-20. Meeting transcripts are the office-hours signal that regenerates the brain (ENGINEERING_ROADMAP.md ED-4).

**Canonical Episode mapping.** One Granola **meeting transcript** maps to one `Episode` of `kind = MEETING_TRANSCRIPT`.
- `externalId` = the meeting/transcript id.
- `occurredAt` = the meeting time (valid-time anchor).
- `participantsHash` = hashed speaker handles from the provider's diarization, never display names.
- `breadcrumb` = `{ provider: "granola", externalId: meetingId, permalink: granola-note-link }`.

**Consume the provider's speaker diarization (do not re-run it).** Granola supplies speaker-attributed turns. The pipeline **consumes that diarization as-is** and does not re-run its own. Each diarized speaker is **mapped to a resolved `DerivedEntity`** (a `PERSON`): the speaker label/handle resolves, deterministically where a key exists and via cascading resolution otherwise, to the same person entity used by Gmail correspondents, Calendar attendees, and Slack members (section 4). This is what lets "what did Maya commit to in last week's call" join across the meeting transcript and the email follow-up.

**Raw retained, enrichment additive.** Retained durably: the chunked raw verbatim transcript text as `Chunk.rawText` in the encrypted zone, with embeddings and FTS over raw (so an exact quote from a call recalls lexically). Layered over that async: who said what was decided/committed (as atomic facts attributed to the resolved speaker entity plus `EntityEdge` links), the meeting summary, action items and decisions, and stated policies into `ProceduralRecord`. Raw transcript text is no longer dropped; the breadcrumb remains for live re-fetch.

**Re-sync cadence.** Scheduled incremental re-sync using a Granola sync token / latest-meeting cursor as the `syncCursor`. Meetings are bursty and discrete; a periodic poll (for example hourly, plus a daily reconcile) is sufficient since a transcript appears once and is then stable.

**Cold-start.** Bounded recent window first (recent meetings), first answer within minutes, then backfill older meeting history asynchronously, surfacing freshness and coverage.

### 3.5 Google Drive and SharePoint (ON DECK, post-MVP-0, browser-use)

> **On deck, not in MVP-0.** Drive and SharePoint are document stores covered by **browser-use connectors** (browser agents), not custom API integrations, and they land with the browser-use slice after MVP-1 (engineering.md Q-3; TASKS.md "On deck" note). No API connector task exists for them. This section records the intended design so the connector abstraction and the security envelope are settled ahead of build.

**One-time session-capture flow to the vault.** The owner performs a one-time login in a controlled browser context; the captured `storageState` (cookies + local storage) is encrypted into the vault under `cred_<id>` as a `BROWSER_STORAGE_STATE` `ConnectionSession` (ERD.md section 4.5). The DB holds only the vault key, never the session (engineering.md SR-6; CLAUDE.md no-secrets rule). Sessions get short retention with forced re-auth.

**Sandbox.** One sandboxed, network-isolated browser context per workspace (engineering.md SR-6). The browser agent runs the captured session inside that sandbox; contexts are not shared across workspaces.

**Read loop.** The browser agent navigates the document store using the captured session, reading document content into the same durable chunked-raw ingestion model: each document maps to an `Episode` of `kind = DOCUMENT` (durable metadata + breadcrumb), the raw document body is chunked into durable `Chunk.rawText` in the encrypted zone with embeddings and FTS over raw, and async enrichment derives facts/summaries/edges additively over it. The raw document body is retained durably, not dropped. Browser acts (if any) write an `ActionLedgerEntry` with a `screenshotRef` (ERD.md section 4.16).

**SSRF egress filtering (SR-7).** Both the browser agent and any live breadcrumb re-fetch enforce SSRF egress filtering: block private IP ranges and cloud metadata endpoints, and allowlist the provider domains (engineering.md SR-7; security-review.md). Any URL the agent or a re-fetch would hit is checked against the allowlist and the private-range/metadata denylist before the request leaves.

---

## 4. Entity resolution across sources

Resolution turns per-source identities into shared `DerivedEntity` rows so a query can join an email correspondent, a calendar attendee, a Slack member, and a Granola speaker into one person (ERD.md section 4.10; TASKS.md TASK-6).

- **Deterministic keys first.** Where a stable key exists (a shared email handle, a workspace member id), resolve deterministically on it.
- **Cascading resolution otherwise.** Fall back to hashed-handle and name-derived matching with a confidence threshold; ambiguous matches stay separate rather than over-merging.
- **Granola speakers map to resolved entities.** The provider's diarized speaker labels resolve into the same `PERSON` entities the other sources use (section 3.4). This cross-source identity is the join key for "across email and the call" questions.
- **Append-and-supersede.** A better resolution supersedes the prior `DerivedEntity` version (deterministic key-match on `entityKey`); the chain is the reversible history (ERD.md section 4.10, ADR-3).

---

## 5. Synthesis cost controls

Synthesis runs an LLM extraction per episode, so a large mailbox or a busy Slack can run up cost. These controls bound it (engineering.md Technical Risks; ERD.md section 4.1).

- **Per-workspace synthesis budget.** Each workspace carries an optional daily synthesis token/cost ceiling (`Workspace.dailySynthesisBudget`, plus the broader `Workspace.tokenBudget`; ERD.md section 4.1). When a workspace hits its ceiling, synthesis defers the remaining backlog to the next window rather than overspending; the query path still serves what is already synthesized, with coverage surfaced.
- **Bounded window first, backfill throttled (window can now be much larger).** Cold-start chunks-and-embeds a recent window first for the first grounded answer (engineering.md ADR-7), then backfills. Because the blocking LLM synthesis is off the hot path, the ingest cost on the path is embed-bound (chunk + embed over raw), not LLM-bound, so the backfill window can now be much larger (1-2 years rather than weeks). The expensive async enrichment pass remains rate-limited under the daily budget.
- **Incremental, changed-only synthesis.** Scheduled re-sync touches only changed episodes via the per-source `syncCursor` (engineering.md TR-4); unchanged episodes are never re-synthesized. Re-opening a thread re-synthesizes only that thread.
- **Per-source poll rate limits.** Each connector's re-sync cadence (section 3) is rate-limited and respects provider API quotas; high-traffic sources (Slack) carry tighter polls only where configured, not globally.
- **Batched extraction.** Synthesis batches episodes into extraction calls where the source shape allows, amortizing per-call overhead.
- **Idempotent synthesis.** Synthesis keys off `Episode.synthesizedAt` and the supersession chain, so a retried or replayed pass does not double-derive facts or double-spend.

---

## 6. Freshness and coverage (exposed on every source)

Every source exposes two signals the answer surface must carry (engineering.md ADR-5, ADR-7, TR-5, TR-8):

- **Freshness:** `Connection.lastSyncAt`, the "as of" timestamp of the last completed re-sync. Stale or disconnected sources flip to `ACTION_REQUIRED` (ERD.md section 4.4; engineering.md TR-6) and their data is flagged stale, never presented as current.
- **Coverage:** `Connection.coverageWindowStart`, how far back the brain has synthesized so far, expanding as the async backfill completes. The first answer carries a coverage indicator, not just freshness, until the backfill finishes.

---

## 7. Cross-references

- **Data model:** `../../ERD.md` (canonical `Episode` section 4.6 with durable chunked-raw `Chunk.rawText`, derived/enrichment brain sections 4.8 to 4.13, action ledger section 4.16). Under governed-raw the former ephemeral `EpisodeRaw` TTL zone (ERD.md section 4.7) is removed; raw is durable in `Chunk.rawText` per `.claude/rules/database.md` (binding).
- **Engineering ADRs/TRs/SRs:** `engineering.md` (ADR-1 two-layer store, ADR-5 scheduled re-sync, ADR-6 hybrid retrieval + 1536 embedding, ADR-7 cold-start, ADR-8 small action path; TR-4, TR-8; SR-3, SR-6, SR-7, SR-9; Q-3, Q-4).
- **Tasks:** `TASKS.md` (TASK-3 lift Gmail, TASK-5 ingest + re-sync, TASK-6 synthesis, TASK-16 Calendar, TASK-19 Slack, TASK-20 Granola, plus the on-deck Drive/SharePoint note).
- **Architecture rationale:** `planning/SELF_IMPROVING_COMPANY_PIVOT.md` (section 2 connector abstraction, section 5 data lake), `planning/ENGINEERING_ROADMAP.md` (ED-4 meeting signal).
