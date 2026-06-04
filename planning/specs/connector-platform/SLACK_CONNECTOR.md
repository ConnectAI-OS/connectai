# Connector Spec: Slack

> Filled connector spec for the Slack source. A connector implements the `Connector` contract from `@connectai/connectors-core`: its `read()` fetches from the provider, synthesizes derived text from the raw bodies, discards the raw, and returns a `ReadResult` (`{ records, nextCursor }`) carrying the derived `LakeRecord[]` (each record is derived text plus a `{ provider, externalId, permalink }` breadcrumb plus a single opaque `participantsHash`) via `AppResult`. The one shared downstream pipeline persists those records; **this connector never writes durable rows.** It honors the BINDING privacy posture (DERIVED-DURABLE, RAW-EPHEMERAL) in `.claude/rules/database.md`. No em dashes (CLAUDE.md); commas, colons, periods, parentheses only.
>
> Grounding: `planning/specs/company-brain-queryable-mvp/INGESTION.md` section 3.3. Build order: Gmail and Calendar first, then Slack (INGESTION.md line 15, TASKS.md TASK-19). Schema: `packages/database/prisma/schema.prisma`.

## 0. Contract conformance

Conforms to @connectai/connectors-core (Connector / LakeRecord / AppResult). read() is synthesize-and-discard: returns a ReadResult ({ records, nextCursor }) carrying the derived LakeRecord[] (derived + breadcrumb + single participantsHash), never raw bodies. read() honors the optional query.window (sinceCursor/after/before/limit) and returns the advanced nextCursor in the ReadResult, which the orchestrator persists. Persistence maps the dotted read kind to the EpisodeKind enum.

**BUILD PREREQUISITE (Gate B human-gated):** the read kind `chat.thread` is NOT yet in the shipped ReadQuery union in `packages/connectors-core/src/types.ts` (which today has only `email.thread` and `calendar.event`). Building this connector requires first adding the union arm, which is a contract change owned by the contract owner and a /buildConnector Gate B STOP condition. Therefore this connector CANNOT self-merge; it lands as a human-reviewed first-of-its-kind connector.

The literal proposed union arm to add:

```ts
| { kind: "chat.thread"; workspaceId: string; providerAccountId: string; window?: ReadWindow }
```

Note: the PERSISTENCE EpisodeKind enum already contains the matching member (CHAT_THREAD for Slack), so NO new EpisodeKind migration is needed. The only contract blocker is the ReadQuery union arm above.

## 1. Identity

| Field | Value |
|-------|-------|
| `CapabilityDescriptor.connectorId` | `slack` |
| `CapabilityDescriptor.provider` | `SLACK` |
| `CapabilityDescriptor.reads` | `['chat.thread']` |
| `CapabilityDescriptor.actions` | `[]` (MVP; post-MVP `['chat.post']`) |
| display name | `Slack` |
| `breadcrumb.provider` | `SLACK` |
| status | `PROPOSED` |

A single connector registered under `connectorId` `slack`, mechanism `API`, backs one or more `Connection` rows (one per connected Slack workspace). The single-privileged-user-per-workspace model applies (INGESTION.md line 14, engineering.md SR-3): all retrieval runs with that one connecting user's (or bot's) visibility. Source-ACL-aware multi-user retrieval is post-MVP.

## 2. Mechanism

`ConnectorMechanism = API`.

A sanctioned first-party API exists at https://api.slack.com (the Web API, now documented at https://docs.slack.dev). Therefore mechanism **MUST** be `API`, never `BROWSER`. The never-browser-if-a-sanctioned-API-exists rule is honored here: Slack offers OAuth plus the `conversations.*` read methods, so no headless browser session is created and `ConnectionSessionKind` is never `BROWSER_STORAGE_STATE` for this connector. Layout-scraping and the browser-storage path are not used (see section 9, section 10).

## 3. Auth model

| Field | Value |
|-------|-------|
| `ConnectionSession.kind` | `OAUTH_TOKEN` |
| authRequirement | OAUTH (standard Slack OAuth v2 / `oauth.v2.access`) |
| `ConnectionSession.scopes` (Json) | the scope set below, recorded as granted |

**Exact OAuth scopes.** Slack v2 OAuth, bot token (preferred) with these granular scopes. Read methods accept either a bot or a user token holding the matching `*:history` scope.

MVP read scopes:

- `channels:read` : list public channels (`conversations.list`).
- `channels:history` : read public channel message history (`conversations.history`, `conversations.replies`).
- `groups:read` : list private channels (opt-in, section 14).
- `groups:history` : read private channel history (opt-in).
- `im:read` and `im:history` : list and read direct messages (opt-in).
- `mpim:read` and `mpim:history` : list and read group DMs (opt-in).
- `users:read` : resolve Slack user ids to stable handles for hashing (see section 6). Returns display names and emails in the response; those values are transient (raw zone) and used only to compute hashes, never persisted.
- Permalinks use `chat.getPermalink`, which requires **no additional scope** beyond a valid token.

Post-MVP act scope (NOT requested in MVP, section 12):

- `chat:write` : only if and when the `post_message` act ships. Held off in MVP to keep Slack read-only.

**New scopes / secrets beyond standard OAuth:** none. Standard Slack OAuth v2 client id plus client secret (the ConnectAI Slack app credentials) plus per-install bot/user token. No bespoke auth, no custom header scheme.

**Vault custody.** The granted token (`xoxb-...` bot token, or `xoxp-...` user token where DMs require user context) is a secret and lives ONLY in the Infisical vault under the `cred_<id>` convention. The DB stores `ConnectionSession.vaultKey` (the `cred_<id>` reference) plus non-sensitive metadata (`kind`, `scopes`). Token plaintext never lands in any DB column and never in logs (database.md section 5; ERD.md section 4.5; engineering.md SR-6).

**Token model.** Slack bot and user tokens do **not** expire on a timer (no refresh-token rotation in the classic grant). They remain valid until the install is revoked: by an admin, by uninstalling the app, by the user, or by Slack for ToS reasons. There is therefore no proactive refresh loop. Revocation surfaces as an `invalid_auth` / `token_revoked` / `account_inactive` error and drives `ACTION_REQUIRED` (section 11).

## 4. Capabilities

`capabilities()` returns a `CapabilityDescriptor`:

```ts
{
  connectorId: "slack",
  provider: "SLACK",
  reads: ["chat.thread"],
  actions: [],            // MVP read-only; post-MVP ["chat.post"]
  scopes: [/* granted Slack OAuth scopes, section 3 */]
}
```

- **reads** : `['chat.thread']`. The dotted read kind is `'chat.thread'`; it maps to `EpisodeKind.CHAT_THREAD` at the persistence boundary (the ingestion orchestrator does this mapping, not the connector). `supportsIncremental` (per-channel `ts` watermark, section 7) and `supportsBackfill` (bounded `oldest`/`latest` window walk, section 7) are connector-internal behaviors of `read()`, not contract fields.
- **actions** : empty in MVP. A future `chat.post` action is specced but not enabled (section 12). When enabled it is added to `actions` and `act()` redacts the posted body in the ledger.

## 5. LakeRecord mapping

`read({ kind: "chat.thread", workspaceId, providerAccountId, window? })` returns a `ReadResult` (`{ records, nextCursor }`) carrying the derived `LakeRecord[]`, one record per thread/bucket. Each record carries derived text, a breadcrumb, and a single `participantsHash`. The dotted `kind` is `'chat.thread'`; it maps to `EpisodeKind.CHAT_THREAD` at the persistence boundary, by the ingestion orchestrator, not by the connector.

| Aspect | Rule |
|--------|------|
| Unit | One Slack **channel thread** (a `thread_ts` reply chain) is one `LakeRecord`. For a busy non-threaded channel, a **time-bucket window** of top-level messages is one record so the channel never becomes one unbounded unit (INGESTION.md 3.3). |
| `LakeRecord.kind` | `'chat.thread'` (maps to `EpisodeKind.CHAT_THREAD` at persistence) |
| `LakeRecord.connectorId` | `slack` |
| `LakeRecord.derived` | Synthesized text only (the synthesize-and-discard output, section 6). Never raw message bodies. |
| `breadcrumb.externalId` | Thread: `channelId + ":" + threadTs` (the `thread_ts` of the root). Bucket: `channelId + ":" + windowStartTs` (the bucket's start ts). |
| `LakeRecord.occurredAt` | Thread root message `ts` (the parent that started the thread), as a `Date`. For a bucket, the window start ts. A late reply re-opens the same unit for incremental synthesis (INGESTION.md line 87); `occurredAt` stays anchored to the root. |
| `LakeRecord.participantsHash` | A SINGLE opaque `hashParticipants()` digest over the thread's/bucket's distinct Slack user ids/handles (one sha256 string, NOT an array). See section 6. Never names, emails, or cleartext Slack user ids. |
| `LakeRecord.breadcrumb` | `{ "provider": "SLACK", "externalId": "<channelId>:<threadTs>", "permalink": "<chat.getPermalink archive link>" }`. The permalink is fetched via `chat.getPermalink(channel, message_ts)` for the thread root (INGESTION.md 3.3). |

**Threading.** `thread_ts` groups a reply chain into one record (the same thread-as-unit model as Gmail). `conversations.replies(channel, ts=threadTs)` materializes the full chain for synthesis. A new reply on an existing thread re-opens that unit (the connector re-emits a `LakeRecord` for the same `externalId` so the synthesizer re-derives over the extended chain).

**Synthesize-and-discard inside read() (NOT durable).** `read()` extracts the message texts of the thread/bucket, per-message author Slack user ids, per-message `ts`, and the `users:read` lookups needed to resolve authors, hands them to the pluggable `synthesize` fn, and then DISCARDS them. None of this raw material is returned or persisted: the only thing crossing the contract boundary is the derived `LakeRecord`. This is the in-process equivalent of the `EpisodeRaw` zone (database.md sections 1, 2).

## 6. Privacy mapping (synthesized vs dropped) -- BINDING

This connector conforms to DERIVED-DURABLE, RAW-EPHEMERAL (`.claude/rules/database.md`, BINDING). `read()` returns derived text **+ breadcrumb + single participantsHash** only; everything content-bearing is synthesized-and-discarded inside `read()` and never crosses the contract boundary.

**Synthesized and durable (written later by the shared pipeline, never by this connector):**

- Derived atomic statements over the thread: `BrainFact.statement` (for example a decision reached, a stated policy, an owner assignment "who owns what"), `ProceduralRecord.statement` (a documented how-we-do-X surfaced in a channel), `EntityRelation` claims, and `Summary.summaryText` for the thread. All are derived text, never verbatim message bodies. Embeddings are vectors over derived text only.
- Resolved `DerivedEntity` rows (PERSON for members, plus org/project entities), joined across sources via entity resolution (INGESTION.md section 4). The join key for a Slack member is the hashed handle, not a name.
- Breadcrumb `{ provider, externalId, permalink }` on every durable `Episode`, `Chunk`, `BrainFact`, etc., so an agent can re-fetch the live Slack message instead of ConnectAI storing it (database.md section 3). Re-fetch is best-effort; a dead breadcrumb degrades honestly to "derived; source no longer available" (database.md section 6).

**Dropped inside read() (synthesize-and-discard, NEVER durable):**

- Raw message text / bodies, and any subjects, snippets, or previews.
- Member, author, and mention **display names** and **email addresses** (including everything returned by `users:read`).
- Per-message provider ids and the message `ts` values of individual replies (beyond the episode `externalId` breadcrumb, which carries the channel id plus the thread/window root ts only).
- **Slack user ids in cleartext.** They are used transiently to compute hashes, then dropped.

**`participantsHash` basis.** `participantsHash` is a single opaque sha256 digest over the normalized, sorted participant set, produced by the shipped `hashParticipants()` helper, here over the thread's/bucket's distinct Slack user ids/handles (not a per-author array). It is UNSALTED, so the same handle yields the same digest within AND across workspaces (it is stable globally). The digest is stable for a given participant set (so the same group resolves consistently across threads). `users:read` is needed only to resolve a user id when the synthesizer wants a human-readable derived entity label; the label is derived text, the address/name source is dropped (section 14).

## 7. Sync / backfill

`Connection.syncCursor` (Json) state shape:

```json
{
  "channels": {
    "C0123": { "lastTs": "1717300000.000100" },
    "C0456": { "lastTs": "1717299500.000200" }
  },
  "backfill": { "C0123": { "oldestReachedTs": "1714708800.000000", "complete": false } }
}
```

- **Watermark / incremental.** Per channel, `lastTs` is the highest message `ts` already ingested. An incremental poll calls `conversations.history(channel, oldest=lastTs)` to pull only newer top-level messages, expands each new or updated `thread_ts` via `conversations.replies`, emits `LakeRecord`s, then advances `lastTs` to the newest `ts` seen. A reply arriving on an older thread is caught because its parent surfaces in the window (or via `latest_reply` bookkeeping) and re-opens that episode (section 5).
- **Contract cursor / window.** `read()` now HONORS `query.window` (`{ sinceCursor, after, before, limit }`): `sinceCursor` carries the serialized per-channel `ts` map (or a single channel `lastTs`) so the connector resumes from it instead of from `Connection.syncCursor` alone, and `after` / `before` / `limit` bound the `oldest` / `latest` window walk and page size. The per-channel `ts` map described in this section is exactly what the connector returns as the `ReadResult.nextCursor` (the advanced watermark); the orchestrator persists it (alongside or as `Connection.syncCursor`) and passes it back on the next call via `window.sinceCursor`. A `cursorReset` in the `ReadResult` signals the orchestrator to discard a stale cursor (for example after a backfill re-anchor).
- **Cold-start window.** On connect, ingest a bounded recent window first (default **last 30 days** of threads per channel) so the first grounded answer computes within minutes (INGESTION.md line 57, engineering.md ADR-7). `Connection.coverageWindowStart` records how far back synthesis has reached; the UI shows both freshness (`lastSyncAt`) and coverage, expanding as backfill completes.
- **Backfill.** After cold-start, asynchronously walk older history per channel via `conversations.history` with a descending `latest`/`oldest` window (paginating, section 8), recording `oldestReachedTs` and flipping `complete` when the accessible history is exhausted. `coverageWindowStart` moves earlier as backfill proceeds.
- **Cadence.** Re-sync is poll-based and rate-limited per channel; high-traffic Slack workspaces carry tighter polls only where configured, not globally (INGESTION.md line 147). Cadence MUST respect the non-Marketplace ceiling (section 8): under the 1-request-per-minute regime, the connector schedules at most one `conversations.history` call per channel per minute and prioritizes channels by recent activity.

## 8. Rate limits & pagination

**Pagination.** `conversations.history` and `conversations.replies` use cursor pagination. Pass `limit` (default 100; documented max 999 for `history`, recommended <= 200 for `replies`). The response carries `response_metadata.next_cursor`; pass it back as `cursor` for the next page; stop when `next_cursor` is empty or `has_more` is false. Backfill additionally uses `oldest` / `latest` Unix-ts bounds to window a range and walks earlier by setting the final returned `ts` as the next `latest`.

**Rate-limit tiers.**

- Standard apps: `conversations.history` and `conversations.replies` are **Tier 3** (50+ requests per minute), up to 1000 messages per page.
- **Non-Marketplace apps (BINDING constraint as of 2025-05-29):** for apps commercially distributed outside the Slack Marketplace, `conversations.history` is throttled to **1 request per minute with `limit` capped at 15 objects** per request. Internal customer-built apps and Marketplace-listed apps keep Tier 3. This materially shapes cadence and backfill duration and is tracked as an open dependency (section 14). For existing non-Marketplace installs the stricter limit applies from 2026-03-03.

**429 backoff.** On HTTP 429 the connector honors the `Retry-After` response header exactly (sleep that many seconds, then retry the same paged request), with jittered exponential backoff on repeated 429s. A 429 is transient: the connector does not mark `ACTION_REQUIRED`, it retries (section 11). The cursor is only advanced after a page is fully processed, so a backoff-interrupted poll resumes idempotently.

## 9. Health check

- **Liveness probe:** `healthCheck()` calls `auth.test`. A `200 { "ok": true }` proves the vaulted token is live and identifies the workspace/team. This is the API-mechanism health check.
- `healthCheck()` returns `AppResult<ConnectionStatus>`, where `ConnectionStatus` is the tagged union `{ state: 'HEALTHY' } | { state: 'ACTION_REQUIRED'; reason } | { state: 'ERROR'; reason }`, not a Prisma enum. Mapping:
  - `auth.test ok:true` plus required scopes present -> `{ state: 'HEALTHY' }`.
  - `auth.test` returns `ok:false` with `invalid_auth` / `token_revoked` / `account_inactive`, or a `missing_scope` on a core read call -> `{ state: 'ACTION_REQUIRED', reason }` (reason carries the Slack error code, for example `token_revoked` or `missing_scope:channels:history`).
  - A transient upstream/network fault on the probe -> `{ state: 'ERROR', reason }`. Pre-OAuth / OAuth-in-progress connection lifecycle states are owned by the persistence layer, not returned by `healthCheck()`.
- **Layout health check: N/A.** Reason: this is an `API` connector, there is no scraped DOM/layout to drift, so no layout-fingerprint health check applies.

## 10. ToS posture

- `ConnectorType.tosRisk = LOW`.
- Notes: read access uses the sanctioned, documented Slack Web API (`conversations.*`, `chat.getPermalink`, `auth.test`, `users.info`) under a proper OAuth install with explicit, user-granted scopes. No scraping, no automation of the web client, no unsanctioned endpoints.
- The never-browser-when-a-sanctioned-API-exists rule is honored: mechanism is `API` (section 2), `ConnectionSessionKind` is `OAUTH_TOKEN` only, and no `BROWSER_STORAGE_STATE` session is ever created for Slack.
- Caveat folded into LOW: the 2025 non-Marketplace rate-limit terms are a usage constraint, not a ToS risk to data handling. We comply by respecting the published limits (section 8) rather than circumventing them, which keeps the posture LOW.

## 11. Error / ACTION_REQUIRED conditions

| Condition | Slack signal | Handling | Resulting status |
|-----------|--------------|----------|------------------|
| Token revoked / app uninstalled / user deactivated | `token_revoked`, `invalid_auth`, `account_inactive` | Stop syncing this connection, surface re-auth prompt | `{ state: 'ACTION_REQUIRED', reason }` (reason = error code) |
| Missing/insufficient scope | `missing_scope` (with needed scope) | Surface re-consent for the missing scope | `{ state: 'ACTION_REQUIRED', reason: 'missing_scope:<scope>' }` |
| Rate limited | HTTP 429 + `Retry-After` | Honor `Retry-After`, jittered backoff, retry same page (transient) | stays `HEALTHY`, no status change |
| Channel not accessible / not in channel | `not_in_channel`, `channel_not_found` | Skip that channel, continue others; if opt-in private/DM, mark it un-ingestable in `config` | stays `HEALTHY` |
| Transient 5xx / network | server error | Retry with backoff, resume from cursor; a probe-time fault surfaces as `{ state: 'ERROR', reason }` | stays `HEALTHY` |
| Permalink fetch fails | `chat.getPermalink` non-ok | Emit the `LakeRecord` with a best-effort or omitted permalink (breadcrumb degrades honestly, database.md section 6) | stays `HEALTHY` |

On the read/act path, errors flow through `AppResult` (`err({ code, message, statusHint })`), never thrown. `token_revoked` and `missing_scope` are the only conditions that gate the connection into `ACTION_REQUIRED`; everything else is transient-retry or per-channel skip.

## 12. Act semantics

**MVP: N/A.** Reason: MVP Slack is read-only; `capabilities().actions` is `[]` and `chat:write` is not requested. `act()` returns an `err` for any action kind.

**Post-MVP `chat.post` (specced, not enabled):**

- Action kind: `'chat.post'`, added to `capabilities().actions` and handled by `act({ kind: 'chat.post', ... })` returning `AppResult<ActionOutcome>` (`{ status: 'SUBMITTED' | 'FAILED', externalId?, detail? }`). Because a posted message is a customer/internal **communication**, per database.md section 4 the `ActionLedgerEntry` (a concern wrapping the `act()` seam) stores a redacted sentinel in `bodySnapshot` / `inputSummary`, never the real posted text.
- Scope: requires adding `chat:write` (section 3). Posts via `chat.postMessage`.
- Approval-gated: like all mutating acts, it executes only on one-tap owner approval (CLAUDE.md loop: propose then act), and the ledger row is append-only with a per-row integrity hash and an attributable approver (ERD.md section 4.16).

## 13. Test fixtures & golden cases

Fixtures live beside this spec (recorded, scrubbed Slack API responses):

- `fixtures/conversations.list.json` : a public-channels listing (drives channel discovery).
- `fixtures/conversations.history.json` : a channel history page including a threaded parent (`thread_ts`), a few standalone messages, and a `response_metadata.next_cursor` to exercise pagination.
- `fixtures/conversations.replies.json` : the reply chain for the threaded parent above.
- `fixtures/chat.getPermalink.json` : a permalink response for the thread root.
- `fixtures/users.info.json` : a `users.read` lookup (carries display name + email, used only to prove they are dropped, not persisted).

**Golden read case.** Input: `read({ kind: "chat.thread", workspaceId, providerAccountId, window: { sinceCursor } })` where `sinceCursor` encodes `{ channels: { "C0123": { lastTs: "1717290000.000000" } } }` plus the fixtures above. Expected output is `ok({ records: LakeRecord[], nextCursor })`:
- `records`: an ordered list of `LakeRecord`s, one per thread/bucket, each with `connectorId: "slack"`, `kind: "chat.thread"`, `breadcrumb.externalId = "C0123:<threadTs>"`, `occurredAt = <thread root ts>`, `participantsHash` a single `hashParticipants()` digest over the thread's author handles (asserted to be one sha256 string, and asserted to contain **no** cleartext user id, name, or email), and `breadcrumb = { provider:"SLACK", externalId, permalink:<from chat.getPermalink fixture> }`.
- A returned `nextCursor` encoding the per-channel `ts` map with `channels["C0123"].lastTs` advanced to the newest fixture `ts` (the orchestrator persists it and passes it back as the next `window.sinceCursor`).
- An assertion that the raw thread material was synthesized-and-discarded inside `read()` (no raw body, subject, snippet, name, or email present on any returned `LakeRecord`).

**Negative privacy-lint fixture.** `fixtures/leak_displayname.json` : a malformed record where a field carries a cleartext display name (and an `externalId` carrying a raw per-message id). A privacy-lint test asserts the connector output (and any persistence-bound mapping) **rejects** this record: the lint fails the build if any durable-bound field contains a name, email, snippet, raw body, or a per-message provider id beyond the unit `externalId`. This guards database.md section 2 at the connector boundary.

## 14. Open dependencies

- **Non-Marketplace `conversations.history` rate limits (2025+).** The 1-request-per-minute, 15-objects-per-page ceiling for non-Marketplace apps (effective 2025-05-29 for new installs, 2026-03-03 for existing non-Marketplace installs) directly constrains poll cadence and backfill duration (section 8). Open decision: pursue Slack Marketplace listing (restores Tier 3) versus operating within the stricter limit. Tracked as a blocking input to Slack throughput planning. Sources: https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps/ and https://docs.slack.dev/apis/web-api/rate-limits/.
- **Private channels and DMs are opt-in via `Connection.config`.** Public channels are ingested by default. Private channels (`groups:*`), DMs (`im:*`), and group DMs (`mpim:*`) are ingested only when explicitly enabled in `Connection.config` (per the single-privileged-user visibility model, INGESTION.md line 14). The `config` shape (which channel ids / scopes are opted in) is a dependency on the connection-setup UI.
- **User-id -> hash resolution needs `users:read`.** Computing `participantsHash` handles and resolving Slack members to `DerivedEntity` labels depends on the `users:read` scope. If `users:read` is not granted, members resolve only by hashed user id with no human-readable derived label.
- **Open / coordination: the shipped `hashParticipants()` is unsalted and global,** so (a) it does NOT provide cross-workspace non-correlation, and (b) the digest of a known address is precomputable (a known email hashes to a known digest), which weakens the one-way property for guessable handles. Adding a per-workspace salt sourced from the vault is a RECOMMENDED, human-gated change to the shared helper (owned by the contract owner, `packages/connections`); until then, specs must not claim cross-workspace non-correlation.
