# Connector Spec: Paperclip

> CON-78 (CON-75 Phase 1, Connector MVP). The productionized `PAPERCLIP` connector covering issues +
> comments + identities, slotting into the existing connector -> LakeRecord -> Episode/Chunk/embedding
> pipeline exactly like Slack / Jira / GitHub. Modality (local / Tailscale / remote) is connection
> CONFIGURATION (base URL + token), not three builds. No em dashes.

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard plus governed-raw: it
returns a `ReadResult` (`{ records, nextCursor }`) whose `LakeRecord[]` carry derived text + breadcrumb
+ a single opaque `participantsHash`, with the raw issue/comment text ONLY on `rawChunks`. `read()`
honors `query.window` (`{ sinceCursor, after, before, limit }`) and returns the advanced `nextCursor`.
The dotted read kind `issue.item` maps to `EpisodeKind.ISSUE_TRACKER_ITEM` at the persistence boundary
(an EXISTING enum member; no migration). Paperclip stays the system of record: no DB mirror, no write-back.

## 1. Identity
- connectorId: `paperclip`
- displayName: `Paperclip`
- provider (breadcrumb.provider): `PAPERCLIP`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES` (the Paperclip control-plane REST API, the same `/api/...` surface this
  agent uses for coordination; GET-only here).
- DECISION: a sanctioned API exists, so mechanism is API (compliant). No browser automation.

## 3. Auth model
- session kind: `OAUTH_TOKEN` (a durable bearer read token; no OAuth dance, no refresh).
- auth requirement: `API_KEY_PASTE` (BYO durable read token, CON-76) plus two non-secret fields the
  operator supplies: the base URL (host OR IP) and the companyId whose issues to ingest.
- CONCRETE ARTIFACT (CON-125): the "durable read token" is an AGENT-SCOPED long-lived Paperclip API
  key, minted at `POST /api/agents/:agentId/keys` (full value shown once). There is no company /
  board level token. Mint it from a least-privilege service agent (the dedicated `ConnectAI-Ingest`
  agent, CON-124), never from a real worker, so a vaulted-key leak cannot carry write powers.
- capabilities().scopes value: `['issues:read', 'comments:read']` (descriptive; Paperclip has no OAuth
  scope model, the token is read-only by construction per CON-76).
- New scopes / new secrets / new vault access beyond standard?: `NO`. Standard BYO-token paste, vaulted
  under `cred_<id>` exactly like the CON-31/CON-42 token providers (Jira/Zoom multi-field shape).
- Vault custody: the vault payload `{ provider: 'paperclip', token, baseUrl, companyId }` lives under
  `cred_<id>`; the DB row holds only the vault key + non-sensitive metadata. The token is request-only,
  never echoed, never logged. The connector receives it via the live factory, never the vault key.
- Token refresh: `N/A` (the read token is durable; no rotation).

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): `N/A`. There is no ConnectAI-side OAuth app to register;
  Paperclip uses an agent-scoped durable read key (CON-76 / CON-125), not an OAuth client.
- Per-user onboarding (what the OPERATOR does): in the self-host console Connect Paperclip card, paste
  (1) a long-lived Paperclip API key minted from an agent page (`POST /api/agents/:agentId/keys`,
  recommended from the dedicated `ConnectAI-Ingest` service agent, CON-124), (2) the Paperclip base URL
  as a host or IP (e.g. `http://100.116.156.44:3100`), and (3) the companyId whose issues to ingest.
  The connect route validates the key live (a GET ping of one issue) before vaulting.
- Preconditions / gating: a board user mints the long-lived API key from the service agent's page
  (governance action, CON-76 / CON-124); the operator must have network reachability to the base URL
  (Tailnet host or IP). No plan tier, no marketplace listing.
- Approval / review lead time: instant once a board user has minted the API key (no external review).
- Provisioning status: `LIVE` (no external provider provisioning is required; the only dependency is a
  board user minting the agent-scoped API key, which CON-76 resolved by redesign).

## 4. Capabilities
- reads: `[ 'issue.item', 'agent.run', 'agent.decision' ]` (CON-82 Phase 2 adds the two agent-history
  read kinds; see section 15).
- actions: `[]` (read-only; Paperclip stays the system of record).
- per read kind -> EpisodeKind at persistence: `issue.item -> ISSUE_TRACKER_ITEM`,
  `agent.run -> ISSUE_TRACKER_ITEM`, `agent.decision -> ISSUE_TRACKER_ITEM` (all the existing enum
  member; a run / decision on a work item is issue-tracker activity, so NO new EpisodeKind / migration
  and the `ask` source gate already covers them).

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one Paperclip issue/task PLUS its comment thread (comments folded
  into the same episode unit, the spike finding: an issue + its comments is one coherent unit).
- kind: `issue.item`
- externalId RULE: `companyId + ':' + issue.id` (stable, collision-free across companies; never a
  per-comment id).
- occurredAt: `issue.updatedAt` falling back to `issue.createdAt` (the last-activity anchor; also the
  incremental watermark basis).
- participantsHash basis: the distinct actor ids on the issue + comments (assigneeAgentId,
  assigneeUserId, createdByUserId, authorAgentId, authorUserId, reporterId). Opaque control-plane ids,
  hashed-and-discarded; NO display names / emails durable.
- breadcrumb: `{ provider: 'PAPERCLIP', externalId: '<companyId>:<id>', permalink:
  '<baseUrl-origin>/<PREFIX>/issues/<identifier>' }` (PREFIX derived from the identifier, e.g. CON).
- derived text: a non-verbatim summary the synthesizer produces from the folded raw + the non-PII ticket
  facts (identifier + status), never a copied body.

## 6. Privacy mapping (synthesized vs dropped) -- BINDING
- Derived durably (in `derived`): a synthesized summary plus the non-PII ticket facts (identifier,
  status) the synthesizer is given.
- Governed-raw durable (rawChunks ONLY): the folded issue title + description + comment bodies,
  token-windowed via the shared `windowRawText` (the retrieval substrate, database rules section 2).
- Dropped after synthesis (never on a non-rawChunks field): raw bodies, comment text, actor display
  names / emails, per-comment ids.
- Confirm: the emitted LakeRecord passes the privacy lint (no forbidden fields, no email in derived,
  opaque participantsHash). Proven by the golden harness + a negative-privacy fixture.

## 7. Sync / backfill
The list endpoint has NO server-side date filter (only limit/offset), so each pass DRAINS all offset
pages, then applies the window in memory and computes one global high-water mark. Comment fetches (the
expensive call) are bounded to the windowed subset, not every issue.
- incremental delta: `window.sinceCursor` carries `{ v:1, watermark: <ISO updatedAt> }`. The transport
  keeps issues strictly NEWER than the watermark (exclusive, so the watermark item is not re-read). A
  new comment bumps the issue's `updatedAt` on the control plane, so the watermark also captures comment
  activity (the comment-id cursor is subsumed).
- cold-start window: `window.after` is the lower bound; with no bound the connector reads the full list.
- backfill: the orchestrator pages BACKWARD by passing `{ before, limit }` and lowering `before` to the
  earliest synthesized episode each page. The transport returns issues strictly OLDER than `before`,
  NEWEST-first, capped at `limit`, so the earliest of the returned page becomes the next `before` and
  paging steps backward with no gap or duplicate. Completion is the orchestrator's `threadsRead === 0`
  when no older issues remain.
- cursor: `nextCursor` is the GLOBAL newest `updatedAt` seen (independent of the window bounds), so a
  BACKFILL page (older issues) never moves the incremental cursor backward; the orchestrator persists it
  as `Connection.syncCursor` and passes it back as the next `window.sinceCursor`.
- cadence: the standard connector poll + reconcile cadence (no connector-specific override).

## 8. Rate limits & pagination
- provider limits: the Paperclip control plane has no published quota for the read token; the transport
  is gentle (the issue list pages, then per-issue comment fetches for the windowed subset only).
- pagination: the issue list is a BARE ARRAY honoring `?limit` and `?offset` (spike finding); the
  transport advances offset until a short page, draining ALL pages each pass (no server-side date
  filter). Comments via `/api/issues/{id}/comments?order=asc`. SCALING NOTE: draining the full list each
  pass is fine for control-plane-sized issue counts (hundreds); a server-side `updatedAt` filter is the
  future optimization when issue volume grows.
- per-issue resilience: an auth failure on a comment fetch (401/403) aborts the pass (the re-auth gate);
  any other per-issue comment failure (404/429/5xx/network) degrades to no comments so one bad issue
  cannot wedge the connection (the issue body still ingests).
- backoff (CON-83, in-transport): every GET is bounded by a per-attempt timeout (AbortController,
  `timeoutMs`, default 15s) and retried with exponential backoff + full jitter (`baseDelayMs` default
  250ms, capped at `maxBackoffMs` default 5s) up to `maxAttempts` (default 3) on a TRANSIENT fault:
  a thrown network/TLS error (`PAPERCLIP_NETWORK_ERROR`), an abort/timeout (`PAPERCLIP_TIMEOUT`), a 429
  (`PAPERCLIP_RATE_LIMITED`, honoring `Retry-After`), or any 5xx (`PAPERCLIP_PROVIDER_ERROR`). A 401/403
  or other 4xx is PERMANENT and returned immediately (no retry). When retries are exhausted the fault
  surfaces as a classified err (never an uncaught throw), so `healthCheck` maps it to `ERROR` and the
  blip is recorded in `ProviderAccount.lastError` rather than crashing the pass. All four knobs are
  optional connection metadata under `paperclip.*` (hardened defaults; override only for a latent remote).

## 9. Health check
- API: a GET of one issue (`/api/companies/{companyId}/issues?limit=1`). Success -> HEALTHY; 401/403 ->
  ACTION_REQUIRED (re-paste the read token); any other failure (network/TLS/timeout/5xx/`PAPERCLIP_BASE_URL_INVALID`)
  -> ERROR (transient, recorded in `lastError`). The probe inherits the in-transport timeout + retry, so a
  slow / unreachable remote yields a clean ERROR verdict, never a hung or throwing health pass.

## 9b. TLS / egress (CON-83, remote modality)
- The operator base URL is taken verbatim and its scheme decides TLS. A public deployment SHOULD be
  `https://paperclip.<domain>` so the bearer read token is not sent in cleartext; `http://` stays allowed
  for a local / Tailnet (IP) deployment where the link is already private.
- TLS certificate verification is the platform default (undici). The transport installs NO insecure
  dispatcher and exposes NO verify-off knob: a bad / self-signed cert on a public base URL fails closed
  as a transient network fault (it is not silently trusted).
- The base URL is validated once at construction. A non-http(s) scheme or an unparseable URL short-circuits
  every request to `PAPERCLIP_BASE_URL_INVALID` (a config error) instead of building a malformed request
  URL that throws at fetch time.

## 10. ToS posture
- tosRisk: `LOW` (ConnectAI's own product, our own control-plane API, an operator-authorized read token
  scoped to their own company).
- ToS notes: GET-only, read-only by construction; never-browser-if-sanctioned-API honored.

## 11. Error / ACTION_REQUIRED conditions
- `PAPERCLIP_UNAUTHORIZED` (401) / `PAPERCLIP_FORBIDDEN` (403) -> `{state:'ACTION_REQUIRED'}`.
- `PAPERCLIP_RATE_LIMITED` (429) / `PAPERCLIP_PROVIDER_ERROR` (5xx/other) / `PAPERCLIP_NETWORK_ERROR`
  (thrown fetch / DNS / connection refused / TLS) / `PAPERCLIP_TIMEOUT` (per-attempt deadline) /
  `PAPERCLIP_BASE_URL_INVALID` (config) -> transient `{state:'ERROR'}` (after the in-transport retries are
  exhausted; recorded in `lastError`).

## 12. Act semantics (if any actions)
- `N/A` (read-only; Paperclip stays the system of record).

## 13. Test fixtures & golden cases
- recorded fixtures: inline `fixtureClient()` (contract test) + an inline fake `fetcher` (transport test).
- golden read cases: `read({ kind: 'issue.item', ... })` -> `ok({ records: [<one folded issue>],
  nextCursor: '{"v":1,"watermark":...}' })`.
- knownForbiddenStrings: the raw title, description, comment body, and actor handles; the lint asserts
  none appear in any non-rawChunks field.
- negative privacy fixture: an actor email planted into `derived`, asserted caught (`CONTAINS_EMAIL`).

## 14. Open dependencies
- Phase 1 (CON-78): no new `EpisodeKind` (`ISSUE_TRACKER_ITEM` exists). The schema change was three
  additive, non-breaking enum members (`ExternalProvider.PAPERCLIP`, `CredentialType.PAPERCLIP_TOKEN`,
  `ProviderAccountKind.PAPERCLIP_COMPANY`).
- Phase 2 (CON-82): two additive `ReadQuery` union members (`agent.run`, `agent.decision`) in
  `@connectai/connectors-core` and their `EPISODE_KIND_BY_READ_KIND` entries (both -> ISSUE_TRACKER_ITEM)
  in `brain-sinks.ts`. STILL no EpisodeKind migration and no `ask` source-gate change.
- Live-tenant e2e validation against a real Paperclip company folds into the connector live-validation
  track (CON-57 family), not blocking this code merge.

## 15. Phase 2 -- Agent-history depth (CON-82)

Extends the connector beyond issues+comments to the full agent history, driven by the loop-svc
multi-kind read fan-out (`apps/loop-svc/src/sync/live.ts`): `capabilities().reads` advertises three
kinds, each gets its OWN per-kind sub-cursor packed into the one composite `Connection.syncCursor`, so
steady-state runs / approvals sync stays cheap. All three persist as `ISSUE_TRACKER_ITEM`.

| Read kind | Source (GET-only) | Episode unit | rawText (governed raw, rawChunks ONLY) | occurredAt | incremental watermark | breadcrumb permalink |
|---|---|---|---|---|---|---|
| `issue.item` | `/api/companies/{c}/issues` + `/api/issues/{id}/comments` + `/api/issues/{id}/documents{,/{key}/revisions}` | one issue + comments + document revisions | title + description + comment bodies + each revision (title + changeSummary + body) | `issue.updatedAt ?? createdAt` | global max `updatedAt` | `/<prefix>/issues/<identifier>` |
| `agent.run` | `/api/issues/{id}/activity` (bare array, drained; issues gated by `updatedAt > watermark`) | one run = activity events sharing a `runId` | the ordered action log (action enum + `details` snippet per event) | max event `createdAt` | global max activity `createdAt` seen | `/<prefix>/agents/<agentId>/runs/<runId>` |
| `agent.decision` | `/api/companies/{c}/approvals` (bare array) | one approval | `payload.title` + `payload.summary` + risks + `decisionNote` + outcome (`status`) | `decidedAt ?? updatedAt ?? createdAt` | global max approval `updatedAt` | `/<prefix>/approvals/<id>` |

- **Activity graph (`participants`).** Each record carries `participants: ParticipantRef[]` (the
  rankable per-person edges) so "who did what" falls out of edges: the assignee / creator / run-agent /
  approver are `ORIGINATOR`, everyone else `PARTICIPANT`. Handles are opaque (`hashParticipant`).
  **Display-label carve-out** (database rules section 2): an agent's company-visible name is resolved
  from a memoized `/api/companies/{c}/agents` map and attached as `ParticipantRef.label`; users get no
  label (the read surface exposes only opaque user ids), degrading honestly to a handle.
- **Privacy.** The activity `details` object (comment body snippet, issue title) and approval payload are
  governed raw -> `rawChunks` only. The privacy lint was extended to ALLOW the `participants` key and
  EXEMPT only `participants[].label` / `participants[].personKey` from the email / verbatim scans (the
  sanctioned carve-out); every other participant field stays scanned and the handle stays asserted
  opaque. Proven by the golden harness (run + decision read cases, run-detail-leak negative fixture) and
  the connector unit test (carve-out passes, a raw value in a non-label participant field still fires).
- **Scaling note.** `agent.run` fetches `/activity` per recently-updated issue (gated by the issue
  `updatedAt` watermark, so steady state only touches changed issues). Bounded by company size; a
  server-side activity filter is the future optimization, same posture as the issue-list drain (section 8).
