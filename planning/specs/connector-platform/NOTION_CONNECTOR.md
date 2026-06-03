# Connector Spec: Notion

> Worked "+1" example for the connector template. Notion stress-tests the template beyond Slack (chat) and Granola (transcripts): it is a DOCUMENT-kind source with a non-scope-based permission model (integration capabilities plus per-page sharing), a search-driven incremental cursor with documented indexing lag, and an optional capability that would leak a forbidden durable field (user email) if requested. This spec is filled against the current (2026) Notion API, https://developers.notion.com . No em dashes (CLAUDE.md): commas, colons, periods, parentheses only.

## 0. Contract conformance

Conforms to @connectai/connectors-core (Connector / LakeRecord / AppResult). read() is synthesize-and-discard: returns a ReadResult ({ records, nextCursor }) carrying the derived LakeRecord[] (derived + breadcrumb + single participantsHash), never raw bodies. read() honors the optional query.window (sinceCursor/after/before/limit) and returns the advanced nextCursor in the ReadResult, which the orchestrator persists. Persistence maps the dotted read kind to the EpisodeKind enum.

A connector's job: implement the `Connector` contract from `@connectai/connectors-core`. `read()` fetches from the provider, synthesizes derived text from the raw page content, discards the raw, and returns a `ReadResult` (`{ records, nextCursor }`) carrying the derived `LakeRecord[]` (each record is derived text plus a `{ provider, externalId, permalink }` breadcrumb plus a single opaque `participantsHash`) via `AppResult`. The connector NEVER writes durable rows. One shared pipeline persists those records (extracting facts, entities, and summaries). Privacy rules in `.claude/rules/database.md` are BINDING.

**BUILD PREREQUISITE (Gate B human-gated):** the read kind `document` is NOT yet in the shipped ReadQuery union in `packages/connectors-core/src/types.ts` (which today has only `email.thread` and `calendar.event`). Building this connector requires first adding the union arm, which is a contract change owned by the contract owner and a /buildConnector Gate B STOP condition. Therefore this connector CANNOT self-merge; it lands as a human-reviewed first-of-its-kind connector.

The literal proposed union arm to add:

```ts
| { kind: "document"; workspaceId: string; providerAccountId: string; window?: ReadWindow }
```

Note: the PERSISTENCE EpisodeKind enum already contains the matching member (DOCUMENT for Notion), so NO new EpisodeKind migration is needed. The only contract blocker is the ReadQuery union arm above.

---

## 1. Identity

| Field | Value |
|-------|-------|
| `CapabilityDescriptor.connectorId` | `notion` |
| `CapabilityDescriptor.provider` | `NOTION` |
| `CapabilityDescriptor.reads` | `['document']` |
| `CapabilityDescriptor.actions` | `[]` |
| display name | `Notion` |
| `breadcrumb.provider` | `NOTION` |
| Status | `PROPOSED` |

Single connector registered under `connectorId` `notion`. `mechanism = API`, `tosRisk = LOW` (sections 2 and 10). `capabilities()` returns a `CapabilityDescriptor` per section 4.

---

## 2. Mechanism

`ConnectorMechanism = API`.

Notion ships a sanctioned, documented public REST API at https://developers.notion.com with a first-class multi-tenant OAuth 2.0 flow for public integrations. Sanctioned API exists = **YES**.

`BROWSER` is **FORBIDDEN** for this connector by the never-browser-if-sanctioned-API rule. There is no compliant reason to drive `notion.so` with `storageState` when a stable, terms-of-service-blessed JSON API covers reads of every page and database the user shares. Browser automation here would be both higher ToS risk and lower fidelity (HTML scraping a virtualized block editor) than the API.

Why the API is compliant: read access is governed by an explicit user grant (the OAuth page-picker, plus ongoing page sharing) and by integration capabilities the developer declares. We request the minimum read capabilities and the no-email user-info variant (sections 3, 6, 14). The API returns structured page metadata, block trees, and database (data source) rows that the shared synthesis pipeline derives from, then drops. Nothing forbidden is persisted durably.

---

## 3. Auth model

| Field | Value |
|-------|-------|
| auth model | OAuth 2.0 (standard authorization-code flow) |
| `CapabilityDescriptor.scopes` | the granted integration-capability set, recorded as strings (section 3.2), e.g. `['read_content', 'read_user_no_email']` |
| token custody | bot `access_token` + `refresh_token` held in the vault under `cred_<id>`, injected into the connector via its live-factory deps (the Gmail vault-backed-dependency pattern), never via any `ConnectorContext` |
| New secrets beyond standard OAuth | **NO** |

### 3.1 Flow (Notion public integration, OAuth 2.0 authorization code)

1. Redirect the owner to the authorization endpoint:
   `https://api.notion.com/v1/oauth/authorize?client_id=<CLIENT_ID>&redirect_uri=<REDIRECT_URI>&response_type=code&owner=user&state=<csrf>`.
2. Notion shows the **page-picker**: the owner selects which pages and databases to share with the ConnectAI integration (the picker only lists resources the owner has full access to; selecting a parent grants child pages). The owner can revise these grants later in Notion under Connections.
3. Notion redirects back to `redirect_uri` with a short-lived `code`.
4. The backend exchanges the code at the token endpoint `POST https://api.notion.com/v1/oauth/token`, authenticating with HTTP Basic auth (`base64(CLIENT_ID:CLIENT_SECRET)`), body `{ grant_type: "authorization_code", code, redirect_uri }`.
5. Notion returns `access_token` (the bot token), `refresh_token`, `bot_id`, `workspace_id`, plus workspace metadata. The natural connection key is `bot_id` (one bot install per workspace).

### 3.2 Permission model (capabilities plus shared pages, NOT granular OAuth scopes)

Notion does **not** use Google-style per-resource OAuth scopes in the authorize URL. Access is the intersection of two independent things:

- **Integration capabilities**, declared on the integration in the Notion developer portal (not per-authorize-request). The capability set enforces which endpoints the token may call and what it may see. The capabilities are: Read content, Update content, Insert content, Read comments, Insert comments, and a user-information tier (one of: No user information, User information without email addresses, User information with email addresses).
- **Shared pages and databases**: the integration can only touch pages and databases the owner has explicitly shared with it (via the OAuth page-picker or later in the Notion Connections UI). Capabilities never exceed the installing user's own permissions: if the owner loses access to a page, so does the integration.

ConnectAI MVP requests, for the integration:

- **Read content** (required for `/v1/search`, page reads, block-children reads, database/data-source queries).
- **User information WITHOUT email addresses** (required to resolve `created_by` / `last_edited_by` user ids; the without-email variant is mandatory, see section 6 and 14).
- NOT Update content, NOT Insert content, NOT Insert comments (MVP is read-only, section 4). Read comments is optional and post-MVP (off by default).

`CapabilityDescriptor.scopes` records this grant. Because Notion has no Google-style OAuth scope strings, the connector reports the integration capabilities it was granted as the scope list, for example `["read_content", "read_user_no_email"]`. The fuller capability/page posture (userInfoTier, shared-surface model) is non-sensitive connection metadata persisted alongside the vault key. None of this carries token material.

### 3.3 Bot token longevity, refresh, vault custody

Notion bot tokens obtained via the public OAuth flow are **refreshable**: the token response includes a `refresh_token`, and a `POST https://api.notion.com/v1/oauth/token` with `grant_type=refresh_token` (Basic auth as above) returns a new `access_token` and a new `refresh_token`. The connector must persist the rotated `refresh_token` each cycle and refresh proactively / on `401`. (Internal-integration static tokens, which never expire, are NOT used: they are single-workspace and unsuitable for a multi-tenant product.)

Vault custody: the bot `access_token` and `refresh_token` are secrets and live **only** in the vault (Infisical) under `cred_<id>`, and reach the connector through its live-factory deps at request time, never through a connector-context session object. The DB row holds the vault key plus non-sensitive metadata (`bot_id`, `workspace_id`, capability list, picker posture), never plaintext, never in logs (database.md section 5).

---

## 4. Capabilities

`capabilities()` returns a `CapabilityDescriptor`:

```ts
{
  connectorId: "notion",
  provider: "NOTION",
  reads: ["document"],
  actions: [],
  scopes: ["read_content", "read_user_no_email"]   // granted Notion capabilities, section 3.2
}
```

- **reads**: `['document']`. The dotted read kind `'document'` maps to `EpisodeKind.DOCUMENT` at the persistence boundary (by the ingestion orchestrator, not the connector). Incremental fetch via `last_edited_time` (search/query sorted descending) and full-pagination backfill are `read()` behaviors, not contract fields. See sections 5 and 7.
- **actions**: empty for MVP (read-only); `act()` returns an `err` for any action kind. A future `append_block` / `create_page` action is post-MVP (section 12).

---

## 5. Episode mapping

`read({ kind: "document", workspaceId, providerAccountId, window? })` returns a `ReadResult` (`{ records, nextCursor }`) carrying the derived `LakeRecord[]`, one per Notion page. The dotted `kind` is `'document'`; it maps to `EpisodeKind.DOCUMENT` at the persistence boundary, by the ingestion orchestrator, not the connector.

| Aspect | Mapping |
|--------|---------|
| Unit | One Notion **page** = one `LakeRecord`. A database **row** is itself a page, so it maps the same way (one row = one page = one record). The container database object is not a unit; its rows are. |
| `LakeRecord.kind` | `'document'` (maps to `EpisodeKind.DOCUMENT` at persistence). Every Notion page is a document, including database rows. |
| `LakeRecord.connectorId` | `notion` |
| `LakeRecord.derived` | Synthesized page-content text (the synthesize-and-discard output, section 6). Never the raw title or block text. |
| `breadcrumb.externalId` | The page **id** (UUID). This is the only per-unit provider id allowed to persist (it is the breadcrumb externalId for the unit). Per-block ids and any per-property provider ids are NOT persisted (database.md section 2). |
| `LakeRecord.occurredAt` | The page `last_edited_time` as a `Date`. This is the valid-time anchor for the synced version of the page: it is what the watermark tracks (section 7) and what makes re-edits re-ingest. |
| `LakeRecord.participantsHash` | A single opaque sha256 digest over the normalized, sorted participant set, produced by the shipped `hashParticipants()` helper (one sha256 string, NOT an array), here over the page actor user **ids**: `created_by.id` and `last_edited_by.id` (and, for database rows, any People-property user ids). Ids only, never names, never emails. It is UNSALTED, so the same handle yields the same digest within AND across workspaces (it is stable globally), the entity-resolution key. |
| `LakeRecord.breadcrumb` | `{ "provider": "NOTION", "externalId": "<pageId>", "permalink": "https://www.notion.so/<workspace-or-page-slug-with-id>" }`. The permalink is the canonical Notion page URL (re-fetchable live). |

Notion-Version note: every breadcrumb re-fetch (and every read call) MUST send the `Notion-Version` header (section 8). The breadcrumb is version-agnostic (it is just the page id and URL), but the live re-fetch that grounds a derived statement must pin a `Notion-Version` so block-tree shape is stable. The connector pins the version it was built and recorded against and records it in `Connection.config` (for example `{ "notionVersion": "2026-03-11" }`), so re-fetch grounding (database.md section 6) is reproducible.

---

## 6. Privacy mapping (BINDING, `.claude/rules/database.md`)

DERIVED-DURABLE, RAW-EPHEMERAL. Raw page content is seen only transiently inside `read()` (synthesize-and-discard) and never crosses the contract boundary.

### 6.1 Transient inside read() (synthesize-and-discard), then DROPPED (never durable)

- Raw page **title** and any rich-text title (titles are forbidden as previews).
- Raw page **body** and all **block text** (paragraphs, headings, lists, callouts, toggles, quotes, code, to-dos): the `GET /v1/blocks/{id}/children` tree text.
- Raw **database/data-source property values** as verbatim text (rich-text properties, select labels used as content previews, raw notes fields).
- Author / editor **display names** and **email addresses** (the `name` and `person.email` fields from `/v1/users`): NEVER fetched durably, and email is never even requested (section 6.3).
- Per-block and per-page provider ids beyond the episode `externalId`.

### 6.2 Synthesized and durable (derived only)

`read()` synthesizes `LakeRecord.derived` from the transient raw page content (then discards it); the shared pipeline later persists only synthesized text from that derived material:

- `BrainFact.statement`: atomic facts, decisions, and policies stated in pages (for example "Refund window is 30 days", "Q3 launch target is September").
- `ProceduralRecord.statement`: how-to / runbook / SOP content captured in process docs.
- `EntityRelation` claims and `DerivedEntity` rows: resolved projects, products, teams, and the relations among them.
- `Summary.summaryText`: a synthesized summary of the page, never the verbatim title or body.
- `Chunk.derivedText` plus embeddings: embeddings are vectors over derived text, never over raw page bodies or titles.
- Durable breadcrumb on every derived row (`{ provider, externalId, permalink }`) so an agent can re-fetch the live page rather than ConnectAI storing it.
- `LakeRecord.participantsHash`: a single opaque sha256 digest over the normalized, sorted actor-set, produced by the shipped `hashParticipants()` helper (section 5), never names or emails. It is UNSALTED and global: the same handle yields the same digest within and across workspaces, so it does NOT provide cross-workspace non-correlation (section 14).

### 6.3 The email capability nuance (CALL-OUT)

Notion's user-info capability has an optional **"Read user information including email addresses"** variant. Email addresses are a FORBIDDEN durable field. The connector MUST request the **WITHOUT-email** variant ("User information without email addresses"). We resolve `created_by` / `last_edited_by` by hashing the user **id**; we never need, never request, and never receive the email. Requesting the with-email variant would pull a forbidden field into the transient (synthesize-and-discard) raw zone needlessly and is prohibited for this connector. (Reinforced in section 14.)

---

## 7. Sync / backfill

`Connection.syncCursor` Json `state`:

```json
{
  "lastEditedWatermark": "2026-05-31T18:04:22.000Z",
  "searchCursor": null
}
```

- **`lastEditedWatermark`**: the maximum `last_edited_time` observed across already-ingested pages. The incremental high-water mark.
- **`searchCursor`**: the in-flight `next_cursor` for a paginated `/v1/search` sweep (null between sweeps).

### 7.1 Incremental

`POST /v1/search` with `{ "sort": { "timestamp": "last_edited_time", "direction": "descending" }, "page_size": 100 }`. Walk results from newest down; stop the page as soon as a result's `last_edited_time` is `<= lastEditedWatermark` (nothing older can be newer). For each page newer than the watermark, emit a `LakeRecord` of kind `'document'` (re-fetching blocks via `GET /v1/blocks/{id}/children` and resolving actor ids via `/v1/users` as needed, all synthesized-and-discarded inside `read()`). Advance `lastEditedWatermark` to the max `last_edited_time` seen this cycle.

`read()` now HONORS `query.window` (`{ sinceCursor, after, before, limit }`): `sinceCursor` carries the serialized `{ lastEditedWatermark, searchCursor }` so the connector resumes from it instead of from `Connection.syncCursor` alone, `after` / `before` bound the `last_edited_time` range, and `limit` caps the records returned this call. The `lastEditedWatermark` described in this section is exactly what the connector returns as the `ReadResult.nextCursor` (the advanced watermark plus any in-flight `searchCursor`); the orchestrator persists it (alongside or as `Connection.syncCursor`) and passes it back on the next call via `window.sinceCursor`. A `cursorReset` in the `ReadResult` signals the orchestrator to discard a stale cursor (for example when a watermark must be re-anchored). Database rows are picked up the same way: query each shared data source (`POST /v1/data_sources/{data_source_id}/query`, formerly `POST /v1/databases/{database_id}/query` before API version 2025-09-03) sorted by `last_edited_time` descending and apply the same watermark stop.

### 7.2 Cold-start window

On first sync, `lastEditedWatermark` is unset. Seed it from `Connection.coverageWindowStart` (for example "ingest pages edited in the last 180 days"). Pages with `last_edited_time` older than `coverageWindowStart` are out of the cold-start window and skipped until a later edit brings them past the watermark. `coverageWindowStart` is recorded on the `Connection` so coverage is auditable.

### 7.3 Full backfill

Paginate `/v1/search` (and each shared data source query) with no recency stop, following `start_cursor` -> `has_more` -> `next_cursor` until `has_more` is false, persisting `searchCursor` between batches so a long backfill is resumable. Backfill respects the same `coverageWindowStart` floor.

### 7.4 Cadence

Poll on a modest interval (for example every 10 to 15 minutes per connection) because Notion has no read webhooks for content changes and the rate budget is small (section 8). Incremental sweeps are cheap (a search top-page plus block fetches only for changed pages).

### 7.5 Caveat: search eventual consistency / indexing lag

`/v1/search` is **eventually consistent**: a page shared or created moments ago may not yet be indexed and can be absent from search results for a short period. Implications:

- Do NOT treat "absent from search" as "deleted". Deletion is inferred from explicit archived/`in_trash` state on a fetched page, not from search omission.
- Just after OAuth, the freshly shared pages may lag in search. Directly shared pages are guaranteed to eventually return; a `Refresh`-style retry (re-run the sweep on the next cadence tick) covers the lag.
- Because of lag, the watermark is advanced from observed `last_edited_time` values, and sweeps overlap slightly (re-emitting an unchanged page is idempotent downstream: same `externalId` + same `occurredAt`), rather than assuming search saw everything in one pass.

---

## 8. Rate limits & pagination

- **Rate**: average **~3 requests/second per connection (per bot token)**. Bursts beyond the average are tolerated but not guaranteed.
- **429**: over-rate requests return HTTP `429` with `code: "rate_limited"` and a `Retry-After` header (seconds). The connector MUST honor `Retry-After` (sleep then retry) and additionally self-throttle to a client-side token bucket near 3 rps with jittered exponential backoff on repeated 429s.
- **Pagination**: cursor-based on `/v1/search`, `GET /v1/blocks/{id}/children`, `/v1/data_sources/{id}/query` (and `/v1/databases/{id}/query` on pre-2025-09-03 versions), and `/v1/users`. Request `page_size` (max **100**, default 100); response carries `results`, `has_more`, `next_cursor`. Feed `next_cursor` back as `start_cursor` until `has_more` is false. GET endpoints take pagination in the query string; POST endpoints in the body.
- **Notion-Version header**: every request MUST send `Notion-Version: <pinned date>` (the connector pins one version, for example `2026-03-11`, recorded in `Connection.config`, section 5). Without it requests are rejected; pinning keeps block-tree and object shapes stable across Notion API releases.
- **Payload limits** (relevant when act lands, section 12): a write payload is capped at 1000 block elements / 500KB, rich-text fields at 2000 chars, people/relation arrays at 100 entries. Read sweeps must therefore page block children for large pages rather than assuming one fetch returns the whole tree.

---

## 9. Health check

A cheap liveness probe proves the bot token is still valid:

- Primary: `GET /v1/users/me` (retrieve the token's own bot user). One request, no pagination, requires only that the token is live.
- Alternative: `POST /v1/search` with `page_size: 1` (proves token liveness and that at least the search surface is reachable).

`healthCheck()` returns `AppResult<ConnectionStatus>`, where `ConnectionStatus` is the tagged union `{ state: 'HEALTHY' } | { state: 'ACTION_REQUIRED'; reason } | { state: 'ERROR'; reason }`, not a Prisma enum. Mapping:

- `200` -> `ok({ state: 'HEALTHY' })`.
- `401 unauthorized` -> token revoked / integration removed / refresh failed -> `ok({ state: 'ACTION_REQUIRED', reason })` (section 11).
- `429` -> `ok({ state: 'HEALTHY' })`, transient, honor `Retry-After`, do not flip status.
- `5xx` / network -> `ok({ state: 'ERROR', reason })`, transient, retry with backoff.

Layout / DOM health check: **N/A**. Reason: this is an API connector (section 2), there is no browser session or rendered layout to validate; token liveness via `/v1/users/me` fully covers health.

---

## 10. ToS posture

`TosRisk = LOW`.

Use is entirely through Notion's sanctioned public API under the Notion developer terms and integration agreement. No scraping, no browser automation, no undocumented endpoints. The never-browser-if-sanctioned-API rule is honored (mechanism `API`, section 2). Reads stay within declared integration capabilities and within pages the owner explicitly shared, which is exactly the access model Notion intends for integrations. Confirmed: no scraping needed for any MVP read path.

---

## 11. Error / ACTION_REQUIRED

| Condition | Provider signal | Handling |
|-----------|-----------------|----------|
| Token revoked / integration removed from workspace / refresh fails | `401 unauthorized` on a read or on token refresh | `healthCheck()` -> `{ state: 'ACTION_REQUIRED', reason }`; the read path returns `err({ code, message, statusHint })`. Owner must re-run OAuth (re-authorize and re-share). |
| Owner un-shares all pages from the integration | Reads succeed but `/v1/search` returns empty `results` | NOT an error. `read()` returns `ok([])` and health stays `{ state: 'HEALTHY' }`. Coverage simply drops to zero; surface a "no shared Notion pages" coverage note, not a failure. |
| Missing capability (for example user-info or read-content not granted) | `403` (`restricted_resource` / capability error) on the affected endpoint | Configuration error, not transient. `healthCheck()` -> `{ state: 'ACTION_REQUIRED', reason }` indicating the integration capability set is insufficient (re-consent / fix capabilities). Should not occur if section 3.2 capabilities were declared. |
| Single page restricted / no longer accessible | `404 object_not_found` or `403 restricted_resource` on one page | Skip that page (best-effort), do not fail the sweep. For an already-derived row, this is a dead breadcrumb: re-fetch grounding degrades honestly to "derived; source no longer available" (database.md section 6). Health stays `{ state: 'HEALTHY' }`. |
| Rate limited | `429` + `Retry-After` | Transient. Honor `Retry-After`, backoff, retry. Do not flip status. |
| Server / network error | `5xx`, timeouts | Transient. Retry with jittered backoff. Do not flip status. |

Distinction that matters: **token-level** failures (`401`, capability `403`) drive `healthCheck()` to `{ state: 'ACTION_REQUIRED' }`; **resource-level** failures (one page `403`/`404`, empty search) do not, they degrade coverage while health stays `{ state: 'HEALTHY' }`.

---

## 12. Act semantics

**MVP: N/A (read-only).** Reason: `capabilities().actions` is empty (section 4); `act()` returns an `err` for any action kind. ConnectAI MVP only ingests-and-derives from Notion.

Post-MVP candidate actions (each added to `capabilities().actions` and handled by `act()` returning `AppResult<ActionOutcome>`, would require the Insert content / Update content capabilities, raising `tosRisk` review):

- `append_block`: `PATCH /v1/blocks/{id}/children` to append derived content (for example post a synthesized summary block into a page). The appended block text is ConnectAI-authored derived content, not a customer-comms send, so the action-ledger `bodySnapshot` need not be sentinel-redacted the way a comms send is; it still records only metadata plus a derived reference, never raw provider bodies (database.md section 4).
- `create_page`: `POST /v1/pages` to create a new page (for example a generated brief) under a shared parent. Same ledger posture: record action metadata and a derived reference.

Either action ships only after explicit privacy-rule review, requires the corresponding capability re-consent, and stays one-tap-approval gated (the owner approves before any mutation).

---

## 13. Test fixtures & golden cases

Recorded fixtures (sanitized, no real names/emails/bodies committed):

- `fixtures/notion/search.json`: recorded `POST /v1/search` response (sorted `last_edited_time` desc) with `results`, `has_more`, `next_cursor`, including at least one plain page and one database row (page).
- `fixtures/notion/blocks_children.json`: recorded `GET /v1/blocks/{id}/children` block tree for a page (paragraphs, headings, a to-do, a nested toggle) to exercise block-text extraction inside `read()` (synthesize-and-discard).
- `fixtures/notion/data_source_query.json`: recorded `POST /v1/data_sources/{id}/query` page (database rows as pages) with `last_edited_time` and property values.
- `fixtures/notion/users.json` and `fixtures/notion/users_me.json`: recorded `/v1/users` (no-email variant: `person.email` ABSENT) and `/v1/users/me` for actor-id resolution and health check.

Golden read case:

- **Input**: `read({ kind: "document", ..., window: { sinceCursor } })` where `sinceCursor` encodes `{ lastEditedWatermark: "2026-05-30T00:00:00Z", searchCursor: null }` plus the recorded search + blocks + users fixtures.
- **Expected output**: `ok({ records: LakeRecord[], nextCursor })`. `records` carries records only for pages with `last_edited_time > watermark`, each with `kind="document"`, `breadcrumb.externalId=<pageId>`, `occurredAt=<last_edited_time>`, `participantsHash` a single `hashParticipants()` digest over `created_by.id` + `last_edited_by.id` (ids only), `breadcrumb={provider:"NOTION", externalId:<pageId>, permalink:<notion.so url>}`, and a synthesized (non-verbatim) `derived` string. Assert block/property text was synthesized-and-discarded inside `read()`. `nextCursor` encodes the advanced cursor: `lastEditedWatermark` = max `last_edited_time` across emitted pages; `searchCursor` = null (sweep complete). The orchestrator persists it and passes it back as the next `window.sinceCursor`.

Negative privacy-lint fixtures (MUST be rejected by the lint that runs over returned `LakeRecord`s and any derived row):

- A record whose `participantsHash` basis (or any durable field) contains an author **display name** -> asserted REJECTED.
- A record / derived row leaking a `person.email` **email address** -> asserted REJECTED.
- A record persisting raw page **title** or verbatim **block text** in a durable field -> asserted REJECTED.
- A record persisting a per-block provider **id** beyond the unit `externalId` -> asserted REJECTED.

---

## 14. Open dependencies

- **Coverage = only shared pages.** Notion's model means ConnectAI sees only what the owner shared with the integration (via the OAuth page-picker or later in Connections). Coverage is owner-controlled and partial by design; the product must communicate "share more pages to widen the brain" and treat empty coverage as a state, not an error (section 11).
- **Search indexing lag.** `/v1/search` is eventually consistent (section 7.5). Newly shared/created pages can be briefly invisible; sync must tolerate lag, overlap sweeps, and not infer deletion from search omission.
- **Deep-fetch cost on large pages.** A page's full text requires walking `GET /v1/blocks/{id}/children` recursively (nested toggles, child pages, synced blocks), each call against the ~3 rps budget. Large/deep pages are the dominant rate cost; the connector must page block children and pace within the bucket (section 8).
- **Bot-token longevity.** Public-integration bot tokens are refreshable via `refresh_token` (section 3.3). The connector must persist the rotated refresh token every cycle and refresh on `401`; a failed refresh is an `ACTION_REQUIRED` re-auth.
- **API version pinning / data-source migration.** The connector pins one `Notion-Version` (section 5). On versions 2025-09-03 and later the database query surface moved to `/v1/data_sources/{id}/query` (a database now contains one or more data sources); the connector must discover `data_source` ids from the database object and target them. Bumping the pinned version is a deliberate, tested change.
- **User-info capability = WITHOUT email (BINDING recommendation).** Request the "User information without email addresses" capability, never the with-email variant. Email is a forbidden durable field; we resolve actors by hashing user ids only (sections 6.3 and 5). This is an explicit configuration constraint on the integration in the Notion developer portal, not just a runtime choice.
- **Open / coordination: the shipped `hashParticipants()` is unsalted and global,** so (a) it does NOT provide cross-workspace non-correlation, and (b) the digest of a known address is precomputable (a known email hashes to a known digest), which weakens the one-way property for guessable handles. Adding a per-workspace salt sourced from the vault is a RECOMMENDED, human-gated change to the shared helper (owned by the contract owner, `packages/connections`); until then, specs must not claim cross-workspace non-correlation.

---

### Sources

- Notion OAuth / authorization: https://developers.notion.com/docs/authorization
- Integration capabilities: https://developers.notion.com/reference/capabilities
- Request limits (rate limits, size limits): https://developers.notion.com/reference/request-limits
- API intro (Notion-Version, base URL, pagination): https://developers.notion.com/reference/intro
- Search endpoint and sorting: https://developers.notion.com/reference/post-search
- Search optimizations and limitations (indexing lag): https://developers.notion.com/reference/search-optimizations-and-limitations
- List users: https://developers.notion.com/reference/get-users
- Data-source upgrade (2025-09-03): https://developers.notion.com/docs/upgrade-guide-2025-09-03
