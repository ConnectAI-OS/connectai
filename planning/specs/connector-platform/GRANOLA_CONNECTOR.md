# Connector Spec: Granola

> Status: BUILT. Implemented at `packages/connections/src/connectors/granola-connector.ts` (+ `granola/transport.ts`, `granola/server.ts`); in-tree summary at `granola/SPEC.md`.

> Granola (AI meeting notes) connector for ConnectAI. Mechanism: official REST API. Read-only source of `meeting.transcript` records. Implements the `Connector` contract from `@connectai/connectors-core`: `read()` fetches from the provider, synthesizes derived text, discards the raw, and returns a `ReadResult` ({ records, nextCursor }) carrying the derived `LakeRecord[]` (derived text plus a `{ provider, externalId, permalink }` breadcrumb plus a single opaque `participantsHash`) via `AppResult`. The one shared pipeline persists those records; the connector never writes durable rows. Privacy posture DERIVED-DURABLE, RAW-EPHEMERAL is BINDING (`.claude/rules/database.md`). No em dashes in this doc.

## 0. Contract conformance

Conforms to @connectai/connectors-core (Connector / LakeRecord / AppResult). read() is synthesize-and-discard: returns a `ReadResult` ({ records, nextCursor }) carrying the derived `LakeRecord[]` (derived + breadcrumb + single participantsHash), never raw bodies. Persistence maps the dotted read kind to the EpisodeKind enum.

**BUILD PREREQUISITE (Gate B) SATISFIED:** the read kind `meeting.transcript` ReadQuery union arm HAS BEEN ADDED to `packages/connectors-core/src/types.ts` in this connector's PR (the human-gated contract edit, reviewed in this PR). Before this edit the shipped union had only `email.thread` and `calendar.event`. Because this arm is a contract change owned by the contract owner, the connector still required human review (the contract edit, plus a new `ExternalProvider.GRANOLA` enum value and its migration), so it landed as a human-reviewed first-of-its-kind connector, NOT a self-merge.

The union arm that was added:

```ts
| { kind: "meeting.transcript"; workspaceId: string; providerAccountId: string; window?: ReadWindow }
```

Note: the PERSISTENCE EpisodeKind enum already contained the matching member (MEETING_TRANSCRIPT for Granola), so NO new EpisodeKind migration was needed; the only schema migration was the new `ExternalProvider.GRANOLA` enum value.

## 1. Identity

| Field | Value |
|-------|-------|
| status | `BUILT` (conforms to the M3 `Connector` contract) |
| `CapabilityDescriptor.connectorId` | `granola` |
| `CapabilityDescriptor.provider` | `GRANOLA` |
| `CapabilityDescriptor.reads` | `['meeting.transcript']` |
| `CapabilityDescriptor.actions` | `[]` |
| display name | `Granola` |
| mechanism | `API` |
| tosRisk | `LOW` (official REST API is the sanctioned path) |
| `breadcrumb.provider` | `GRANOLA` |
| Vendor category | AI meeting notes (desktop notetaker, diarized transcript plus AI summary) |
| Surfaces | One official REST API (`https://public-api.granola.ai/v1/`), one official MCP server (alternative auth, section 3), one flagged unofficial WorkOS-JWT path (fallback only, section 10) |
| Default integration | Official REST API with a static bearer key (`grn_...`) |

Granola is a read-only source. It contributes meeting intelligence to the company brain and accepts no write-backs (section 12).

## 2. Mechanism

`mechanism = API`.

- **Sanctioned API exists = YES.** Granola shipped an official REST API in Feb-Mar 2026 at base `https://public-api.granola.ai/v1/`. Under ConnectAI's never-browser-if-sanctioned-API rule, the existence of a sanctioned API forbids a `BROWSER` mechanism for this connector.
- **Browser forbidden.** `BROWSER` is not used. Granola is desktop-only with no web app, so there is no DOM surface to drive or scrape even if browser mechanism were permitted. Browser mechanism is therefore both forbidden (rule) and impossible (no web app).
- **Local-file read is DEAD.** The local Granola cache has been encrypted since v6 (~Mar 2026). Reading `~/Library/Application Support/Granola/...` cache files directly is no longer viable and is not attempted.
- **Conclusion.** The connector talks HTTP to the official REST API only. The MCP server (section 3) is noted as an alternative auth transport but the `grn_` key REST path is the implemented default because it is the simplest backend integration (a static bearer header, no token-refresh dance).

## 3. Auth model

| Field | Value |
|-------|-------|
| auth model | API key paste (key-paste, not OAuth) |
| `CapabilityDescriptor.scopes` | `['api_key']` (a key-paste sentinel, NOT a set of OAuth scopes) |
| Secret material | A Granola personal API key, format `grn_...`, created in the desktop app under Settings -> Connectors -> API keys |
| Transport header | `Authorization: Bearer grn_KEY` |
| key custody | The `grn_` key is held in the vault under `cred_<id>` and reaches the connector via its DI / live-factory deps (like Gmail's vault-backed deps), NOT via any `ConnectorContext.session`. There is no `ConnectorContext` in the contract. |

Notes:

- **Not an OAuth app registration.** Onboarding is a **key paste**, not an OAuth consent redirect. The user generates the `grn_` key in the Granola desktop app and pastes it into ConnectAI. There is no client-id/client-secret app to register, no redirect URI, no authorization-code exchange. `capabilities().scopes` is `['api_key']` to mark the key-paste model rather than carrying real OAuth scope strings.
- **No new secrets beyond the key-paste = NO additional secrets.** The connector requires exactly one secret (the `grn_` key). No per-request signing secret, no refresh token, no second credential.
- **Vault custody.** On connect, ConnectAI writes the `grn_` plaintext to the vault under `cred_<id>`. The bearer is read from vault at request time and injected into the connector through its live-factory deps (the same vault-backed-dependency pattern Gmail uses), never through a connector-context session object. The DB row holds only the vault key plus non-sensitive metadata (scope, created-at), never the plaintext, never in logs.
- **Expiry.** The key has no documented expiry. It remains valid until the user revokes it in the desktop app, or until plan-tier access is lost (section 11). There is no refresh cycle to manage.
- **Plan-tier gating (onboarding precondition).** Self-service key creation is a **Business plan** capability. **Enterprise** workspaces require admin approval and may route through a separate Enterprise API. Onboarding must surface this: if the user cannot self-create a key (Enterprise without admin approval, or a lower tier that lacks API access), the connect flow explains the gating rather than failing opaquely. Tier is not machine-detectable pre-key, so the UI states the requirement and the first health check (section 9) confirms the pasted key actually works.
- **MCP as alternative auth (noted, not default).** Granola also exposes an official MCP server at `https://mcp.granola.ai/mcp` using OAuth 2.1 + PKCE, with tools `list_meetings`, `get_meetings`, `get_meeting_transcript`, `query_granola_meetings`. This is a legitimate alternative authentication and transport. ConnectAI does not implement it for v1 because the static `grn_` bearer over REST is simpler for an unattended backend (no PKCE redirect, no token refresh). MCP is retained as a documented alternative if a future workspace prefers OAuth over a pasted key (section 14).

## 4. Capabilities

`capabilities()` returns a `CapabilityDescriptor`:

```ts
{
  connectorId: "granola",
  provider: "GRANOLA",
  reads: ["meeting.transcript"],
  actions: [],
  scopes: ["api_key"]
}
```

- **reads: `['meeting.transcript']`.** The dotted read kind `'meeting.transcript'` maps to `EpisodeKind.MEETING_TRANSCRIPT` at the persistence boundary (by the ingestion orchestrator, not the connector).
  - Incremental fetch via the `created_after` filter plus cursor pagination (section 7) is a behavior of `read()`, not a contract field. `read()` honors the optional `query.window` ({ sinceCursor, after, before, limit }): Granola maps `window.after` -> `created_after` and `window.sinceCursor` -> the persisted created-at watermark, and returns the advanced watermark as `ReadResult.nextCursor` (which the orchestrator persists, section 7).
  - Backfill is **structurally capped**: the API returns only notes that already have a generated AI summary AND a transcript. Notes still processing, or never summarized, do not appear. This is a hard, vendor-side data limit, not a ConnectAI choice. Backfill can walk `created_after` backward but can never surface an un-summarized older meeting (section 7, section 14).
- **actions: `[]`.** Granola is a read-only source. The connector exposes no `act()` capabilities; `act()` returns an `err` for any action kind (section 12).

## 5. LakeRecord mapping

**Unit:** one Granola note (one meeting) maps to exactly one `LakeRecord`. The dotted `kind` is `'meeting.transcript'`; it maps to `EpisodeKind.MEETING_TRANSCRIPT` at the persistence boundary, by the ingestion orchestrator, not the connector.

| `LakeRecord` field | Source / derivation |
|-----------------|---------------------|
| `connectorId` | `"granola"` |
| `kind` | `"meeting.transcript"` (maps to `EpisodeKind.MEETING_TRANSCRIPT` at persistence) |
| `derived` | Synthesized meeting summary / decisions text produced from the transcript (the synthesize-and-discard output, section 6). Never the verbatim transcript or Granola's own summary string. |
| `breadcrumb.externalId` | The Granola note `id` (from `GET /v1/notes`). This is the ONLY per-note provider id that persists, and only inside the breadcrumb. |
| `occurredAt` | The meeting time as a `Date`: the note's created / meeting timestamp from the note record. |
| `participantsHash` | A single opaque sha256 digest over the normalized, sorted participant set, produced by the shipped `hashParticipants()` helper (one sha256 string, NOT an array), here over the transcript's diarized speaker handles. The basis is the **speaker handles**, NOT the owner `name`/`email` (which are dropped, section 6). It is UNSALTED, so the same handle yields the same digest within AND across workspaces (it is stable globally), which is the entity-resolution key. |
| `breadcrumb` | `{ "provider": "GRANOLA", "externalId": "<noteId>", "permalink": "<granola note url>" }` |

**Synthesize-and-discard inside read() (transient, then dropped):**

`read()` fetches and consumes, then DISCARDS:

- The diarized transcript turns: an ordered list of `{ speakerHandle, text }` from `GET /v1/notes/{id}?include=transcript`. ConnectAI **consumes Granola's diarization as-is and does NOT re-diarize.** The `speaker.source` Granola provides is the diarization signal; ConnectAI trusts it.
- The note `summary` text (the AI-generated meeting summary).
- The note `title`.
- The owner block `{ name, email }` (used transiently only if a synthesize step needs it for entity resolution, then dropped; see section 6 for the binding rule that none of it persists).

`read()` passes this raw material to the pluggable `synthesize` fn (meeting facts, decisions, action items, who-said-what-policy statements) to build `LakeRecord.derived`, then discards the raw. Nothing raw crosses the contract boundary: `read()` returns a `ReadResult` ({ records, nextCursor }) carrying the derived `LakeRecord[]` via `AppResult`. Extraction into `BrainFact` / `Summary` / `EntityRelation` rows is the shared pipeline's job at persistence, not the connector's.

## 6. Privacy mapping (BINDING)

Authority: `.claude/rules/database.md`, posture DERIVED-DURABLE, RAW-EPHEMERAL. This section is binding, not advisory.

**Durable (allowed):**

- The single hashed speaker-set handle in `LakeRecord.participantsHash` (one opaque sha256 digest over the normalized, sorted speaker set, produced by the shipped `hashParticipants()` helper; it stores no name or address). It is UNSALTED and global: the same handle yields the same digest within and across workspaces, so it does NOT provide cross-workspace non-correlation (section 14).
- The breadcrumb `{ provider, externalId, permalink }`.
- `LakeRecord.occurredAt` (the meeting timestamp).
- Synthesizer outputs in the shared derived zone: meeting facts, decisions, action items, who-said-what-policy statements, and embeddings over that derived text. These are produced by the shared pipeline, NOT by this connector.

**Dropped after synthesis (FORBIDDEN durable, ever):**

- The note `title` (a title must never be persisted as a subject, snippet, or preview).
- The owner `name` and owner `email` (display names and email addresses are forbidden durable).
- Any speaker display names or addresses (only hashed handles persist).
- The AI `summary` text (verbatim provider-derived body; the durable artifact is ConnectAI's own re-synthesis, not Granola's summary string).
- The verbatim transcript turns (raw transcript text is forbidden durable).
- The per-note provider id beyond the breadcrumb `externalId`. No secondary message/segment ids persist.

**Transient zone:** all of the dropped items above are seen only transiently inside `read()` (the in-process synthesize-and-discard equivalent of the ephemeral `EpisodeRaw` zone) and nowhere durable. Once `read()` has built `LakeRecord.derived`, the raw material is discarded and never returned across the contract boundary.

**Secrets:** the `grn_` key lives only in the vault under `cred_<id>`. DB rows hold only `vaultKey`. Never in logs.

**Grounding degrades honestly:** the breadcrumb `permalink` re-fetch is best-effort enrichment. If a Granola note is deleted or the key loses access, the derived statement remains the durable citation and the answer surfaces a "derived; source no longer available" state rather than fabricating.

## 7. Sync / backfill

`Connection.syncCursor` (Json) state shape:

```json
{ "lastCreatedAt": "<ISO-8601 timestamp>", "cursor": "<opaque granola cursor or null>" }
```

- **Watermark:** `created_after`. Incremental polls request notes created after `lastCreatedAt`. `read()` exposes this watermark through the contract: `query.window.sinceCursor` carries the persisted created-at watermark into `read()`, and `read()` returns the advanced watermark as `ReadResult.nextCursor`, which the orchestrator persists back into `lastCreatedAt`. `query.window.after` maps to `created_after` for an explicit lower bound.
- **Cursor:** within a single poll, walk pages with the Granola `cursor` token while `hasMore` is true (section 8). `cursor` in `syncCursor` holds the in-progress page token so an interrupted multi-page poll resumes mid-walk; it is cleared (null) once a poll fully drains.
- **Cold-start window:** on first connect, seed `lastCreatedAt` to `now - N days` (default cold-start window, e.g. last 30 days) and ingest summarized+transcribed notes in that window. `Connection.coverageWindowStart` is set to this cold-start boundary so the UI can state how far back coverage reaches.
- **Backfill:** to extend coverage earlier than the cold-start window, walk `created_after` backward in windows (decrement the boundary, page each window). Backfill is **structurally capped**: only notes that already have an AI summary AND a transcript are ever returned. Older meetings that were never summarized are permanently invisible to the API and cannot be backfilled. `coverageWindowStart` reflects the earliest summarized note actually retrieved, and the UI must communicate that pre-summary-era meetings are not present (section 14).
- **Advancing the watermark:** after a poll fully drains, set `lastCreatedAt` to the max `created_at` seen (or the poll start time if zero new notes), and null the page `cursor`. This advanced watermark is what `read()` returns as `ReadResult.nextCursor` for the orchestrator to persist.
- **Cadence:** poll on a periodic schedule (e.g. every 15 minutes), well within rate limits (section 8). Granola has no documented push webhook on the REST API, so incremental sync is poll-based on the `created_after` watermark. (A Zapier "new note" trigger exists as a separate vendor surface; payload depth is unverified, section 14.)

## 8. Rate limits & pagination

- **Rate limits:** burst 25 requests / 5 seconds; sustained 5 requests / second (300 / minute). Exceeding returns HTTP 429.
- **Client posture:** keep the steady-state poll well under 5 req/s. A token-bucket limiter sized to the sustained 300/min (with burst headroom of 25/5s) governs all calls. Backfill walks respect the same limiter so a deep backfill cannot trip 429.
- **Pagination:** cursor-based. `GET /v1/notes` returns a page plus `cursor` and `hasMore`. Loop: issue request, process page, if `hasMore` then re-issue with the returned `cursor`, until `hasMore` is false. Persist the in-flight `cursor` in `syncCursor` (section 7) for resumability.
- **429 backoff:** on 429, honor `Retry-After` if present, else exponential backoff with jitter (e.g. 1s, 2s, 4s, capped) and resume from the persisted `cursor`. 429 is transient and never escalates to `ACTION_REQUIRED` (section 11).

## 9. Health check

- **Probe:** `GET /v1/notes?limit=1` with the `Authorization: Bearer grn_KEY` header. A 2xx with a well-formed page proves both liveness (API reachable) and key validity (bearer accepted) in one cheap call.
- **Status mapping.** `healthCheck()` returns `AppResult<ConnectionStatus>`, where `ConnectionStatus` is the tagged union `{ state: 'HEALTHY' } | { state: 'ACTION_REQUIRED'; reason } | { state: 'ERROR'; reason }`, not a Prisma enum.
  - 2xx -> `ok({ state: 'HEALTHY' })`.
  - 401 (invalid, revoked, or expired key) -> `ok({ state: 'ACTION_REQUIRED', reason: 'invalid_credentials' })` (re-paste a fresh key).
  - 403 (key valid but plan tier no longer grants API access, e.g. plan downgrade or Enterprise approval revoked) -> `ok({ state: 'ACTION_REQUIRED', reason: 'plan_access_lost' })`.
  - 429 -> `ok({ state: 'HEALTHY' })`, transient; retry with backoff (section 8). Not a health failure.
  - 5xx / network -> `ok({ state: 'ERROR', reason })`, transient; retry. Repeated hard failures do not by themselves become `ACTION_REQUIRED` (that is reserved for credential/access problems the user must fix).
- **Cadence:** run the probe at connect time, before each scheduled poll batch, and on demand from the connection settings UI.

## 10. ToS posture

- **Official REST API: `tosRisk = LOW`.** Granola's ToS sanctions use of the official API. "Services" in the ToS includes "any related APIs", and the official REST API is the explicitly provided, sanctioned integration surface. Using a self-created `grn_` key through the documented endpoints is the sanctioned path.
- **Prohibited by ToS:** scraping, crawling, and reverse engineering. The connector does none of these on the official path.
- **never-browser honored:** because a sanctioned API exists, the connector uses `mechanism = API` and never drives a browser. There is additionally no web app to drive (section 2). The rule is honored both by policy and by the absence of any DOM surface.
- **Unofficial WorkOS-JWT path is MEDIUM-HIGH and FALLBACK ONLY.** A reverse-engineering path exists: `api.granola.ai` with a short-lived WorkOS-issued JWT extracted from `~/Library/Application Support/Granola/supabase.json`. This is **not** used by default. It is `tosRisk` MEDIUM-HIGH because it relies on reverse engineering (a ToS-prohibited activity), is brittle (single-use refresh-token rotation, Granola has already broken it once), and depends on reading a local app file. The connector MUST default to the official REST API and may only consider the unofficial path as an explicitly-flagged, separately-approved fallback. It is not part of the v1 default behavior.

## 11. Error / ACTION_REQUIRED

| Condition | HTTP | Disposition |
|-----------|------|-------------|
| Invalid / revoked / expired `grn_` key | 401 | `{ state: 'ACTION_REQUIRED', reason: 'invalid_credentials' }`. User re-creates a key in the desktop app and re-pastes. |
| Plan downgrade or lost Enterprise approval removing API access | 403 (or 401 depending on vendor) | `{ state: 'ACTION_REQUIRED', reason: 'plan_access_lost' }`. User must restore Business-tier access or obtain admin approval. |
| Rate limit exceeded | 429 | Transient. Backoff with `Retry-After`/jitter, resume from persisted cursor (section 8). Stays `{ state: 'HEALTHY' }`. |
| Server / network error | 5xx, timeout | Transient. `healthCheck()` reports `{ state: 'ERROR', reason }`; `read()` returns `err({ code, message, statusHint })` and retries. |
| Malformed / unexpected payload | 2xx with bad shape | Log a synthesis-skip for the affected note, continue the page. Does not flip connection status. |

On the read/act path, errors flow through `AppResult` (`err({ code, message, statusHint })`), never thrown. Pre-connect and mid-connect lifecycle states (key pasted, first health check not yet returned) are owned by the persistence layer, not returned by `healthCheck()`.

## 12. Act semantics

N/A. Granola is a read-only source: the official API exposes note/transcript reads only, and ConnectAI treats meeting notes as a sensing input, not an actuation target. The connector declares `actions: []` (section 4); `act()` returns an `err` for any action kind. No `ActionLedgerEntry` rows originate from this connector.

## 13. Test fixtures & golden cases

- **Recorded HTTP fixtures:**
  - `GET /v1/notes` (a cursor page: includes `id`, `title`, `owner {name,email}`, `summary`, `created_at`, plus `cursor` and `hasMore`).
  - `GET /v1/notes/{id}?include=transcript` (full note with `transcript` as `{ speaker source, text }` turns).
  - A second `/v1/notes` page exercising `cursor` + `hasMore: true -> false` pagination.
- **Golden read case:** feed the recorded fixtures through `read({ kind: "meeting.transcript", ... })` and assert the returned `ok({ records: LakeRecord[], nextCursor })` has each `LakeRecord` with `connectorId="granola"`, `kind="meeting.transcript"`, `breadcrumb.externalId` equal to the note `id`, `occurredAt` equal to the meeting timestamp, `breadcrumb` equal to `{provider:"GRANOLA", externalId, permalink}`, `participantsHash` a single `hashParticipants()` digest over speaker handles only, and `derived` a synthesized (non-verbatim) string. Assert that the diarized turns and Granola summary text were synthesized-and-discarded inside `read()` and never appear on the returned record.
- **Negative privacy-lint fixture (must reject):** a fixture where a returned `LakeRecord` (or any persistence-bound mapping) erroneously includes `owner.email` (or `title`, or verbatim transcript text). The privacy lint MUST flag and reject it. This guards the binding rule of section 6: owner email/name, title-as-preview, summary text, and verbatim transcript must never reach a durable column.
- **429 backoff case:** a fixture returning 429 then 200 asserts the limiter backs off and resumes from the persisted cursor without dropping or duplicating notes.
- **401 case:** a 401 fixture asserts `healthCheck()` returns `ok({ state: 'ACTION_REQUIRED', reason: 'invalid_credentials' })`.

## 14. Open dependencies

1. **THE SUMMARY+TRANSCRIPT-ONLY BACKFILL GAP (primary).** The REST API only returns notes that already have both an AI summary and a transcript. Meetings that were never summarized (older meetings, recordings still processing, abandoned notes) are structurally invisible and can never be backfilled. ConnectAI's coverage UI MUST reflect this honestly: `coverageWindowStart` shows the earliest summarized note retrieved, and the UI must state that pre-summary or un-summarized meetings are not present, so the owner does not assume the brain has total meeting history.
2. **Business-plan gating.** Self-service `grn_` key creation requires the Business plan; Enterprise needs admin approval and may use a separate Enterprise API. Onboarding must communicate the tier requirement, and a plan downgrade is an `ACTION_REQUIRED` condition (section 11). Programmatic tier detection pre-key is unavailable; confirmation comes from the first health check.
3. **MCP / OAuth as alternative auth.** The official MCP server (`https://mcp.granola.ai/mcp`, OAuth 2.1 + PKCE, tools `list_meetings`/`get_meetings`/`get_meeting_transcript`/`query_granola_meetings`) is a viable alternative transport not implemented in v1. Revisit if a workspace prefers OAuth over a pasted key.
4. **Unofficial WorkOS-JWT fallback (flagged).** The `api.granola.ai` + WorkOS-JWT-from-`supabase.json` path is MEDIUM-HIGH ToS risk, brittle, and reverse-engineering-based. It is a flagged fallback only and requires separate approval before any use. Default stays on the official API.
5. **Zapier trigger payload depth (verify if used).** A Granola Zapier "new note" trigger exists as a separate vendor surface. If ever used for push-style incremental sync, verify the trigger payload includes enough (note id, timestamp, transcript availability) before relying on it; current assumption is poll-based incremental via `created_after`.
6. **Open / coordination: the shipped `hashParticipants()` is unsalted and global,** so (a) it does NOT provide cross-workspace non-correlation, and (b) the digest of a known address is precomputable (a known email hashes to a known digest), which weakens the one-way property for guessable handles. Adding a per-workspace salt sourced from the vault is a RECOMMENDED, human-gated change to the shared helper (owned by the contract owner, `packages/connections`); until then, specs must not claim cross-workspace non-correlation.
