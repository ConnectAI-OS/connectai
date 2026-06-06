# Connector Spec: Intercom

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns a `ReadResult`
(`{ records, nextCursor }`) carrying `LakeRecord[]` entries. Under GOVERNED-RAW (database rules section 2)
each record is derived text, a breadcrumb, one opaque `participantsHash`, and the durable `rawChunks`
substrate (the token-windowed conversation subject + body + part bodies). Raw provider text persists ONLY
on `rawChunks`; every other field stays synthesized or handle-only (no raw body in `derived`). `read()` honors
`query.window` (`{ sinceCursor, after, before, limit }`) and returns the advanced `nextCursor`, which the
orchestrator persists. The read kind `support.ticket` maps to `EpisodeKind.SUPPORT_TICKET` at the
persistence boundary.

## 1. Identity
- connectorId: `intercom`
- displayName: `Intercom`
- provider (breadcrumb.provider): `INTERCOM`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, Intercom REST API 2.15, `https://api.intercom.io`
- DECISION: Intercom has a sanctioned REST API for conversations. The connector uses that API with
  OAuth bearer tokens. Browser automation is forbidden because a sanctioned API exists.

Research notes from official Intercom docs, checked 2026-06-04:
- Intercom requires OAuth for public integrations that access other customers' Intercom data. The
  authorize URL is `https://app.intercom.com/oauth`, and the token exchange endpoint is
  `https://api.intercom.io/auth/eagle/token`.
- The OAuth scope needed for this read-only connector is `read_conversations`, surfaced in the
  Developer Hub as "Read conversations".
- Conversation search is `POST /conversations/search`, supports `created_at` and `updated_at`
  timestamp filters, cursor pagination with `starting_after`, and page size up to 150.
- Full conversation fetch is `GET /conversations/{id}`. It returns the source and conversation parts,
  with a hard limit of 500 parts.
- Health probe is `GET /me`.
- REST rate limits return `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`
- capabilities().scopes value: `['read_conversations']`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new Intercom OAuth client
  credentials and the `read_conversations` scope.
- Vault custody: the per-workspace OAuth access token lives in the vault under `cred_<id>`. The DB
  holds only the credential row id and non-sensitive provider metadata. The connector receives a
  resolved token via its live factory and never receives the vault key.
- Token refresh: `N/A`. Intercom OAuth returns a bearer access token. The connector treats a 401 or
  403 from `/me` as `ACTION_REQUIRED` re-authorization.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): create a ConnectAI public app in the Intercom Developer
  Hub (`https://app.intercom.com/a/apps/_/developer-hub`), enable OAuth, configure HTTPS redirect URIs
  for `/oauth/intercom/callback`, request the `read_conversations` permission, and store
  `INTERCOM_CLIENT_ID` plus `INTERCOM_CLIENT_SECRET` in the platform secrets vault, not in any
  per-user `cred_<id>` secret.
- Per-user onboarding (what the USER does): click Connect Intercom, approve the Intercom OAuth consent,
  and return to ConnectAI. ConnectAI writes a per-workspace vault credential containing the bearer
  token and granted scope metadata.
- Preconditions / gating: the Intercom workspace must allow installing public or unlisted apps. Public
  app review is required before broad third-party distribution. API IP allowlisting, if enabled by the
  customer, must allow ConnectAI egress.
- Approval / review lead time: Intercom public app review typically takes 7 to 14 days. Product or
  platform owner submits and tracks the review.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'support.ticket' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `support.ticket -> SUPPORT_TICKET`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one Intercom support or sales conversation.
- kind: `support.ticket`
- externalId RULE: Intercom conversation id.
- occurredAt: conversation `updated_at`, falling back to `created_at` when needed.
- participantsHash basis: Intercom contact/admin/team/bot ids only, drawn from `contacts`,
  `teammates`, `source.author.id`, and conversation part author ids. Names and emails never feed the
  hash.
- breadcrumb: `{ provider: 'INTERCOM', externalId: conversation.id }`. No permalink is emitted until a
  stable workspace URL template is provisioned.
- derived text: constrained support-ticket synthesis over the conversation source and conversation-part text,
  plus non-PII status metadata such as open/closed/snoozed, priority, SLA state, first response timing,
  AI resolution state, and sales outcome.

## 6. Privacy mapping (governed-raw) -- BINDING
- Synthesized (in `derived`): pain point, product gap, resolution, ticket status, non-PII timing
  and outcome categories. No raw bodies.
- Durable on `rawChunks` ONLY (the governed-raw substrate, database rules section 2): the conversation
  source subject + body and the conversation-part bodies, token-windowed via the shared `windowRawText`
  (HTML/quoted-printable cleaned, no email stripping for lexical recall).
- Never emitted on ANY field, including `rawChunks`: contact/admin/team names, emails, company names,
  custom attributes, per-message part ids, attachment names/URLs, and email history (the transport
  assembles `rawText` from subject + body + part bodies only; ids are hashed into `participantsHash`).
- Confirm: emitted LakeRecords pass the privacy lint (no email in `derived`, no raw fixture strings on a
  non-`rawChunks` field, an opaque `participantsHash`), AND the same conversation text is reconstructable
  from `rawChunks` (chunked, seq-contiguous from 0).

## 7. Sync / backfill
- incremental delta: search conversations by `updated_at` greater than `window.sinceCursor`.
- cold-start window: search conversations by `updated_at` greater than `window.after`, bounded by
  `window.limit`.
- backfill: older date windows run behind recent sync with the same search endpoint and page caps.
- cursor: the max `updated_at` observed, serialized as an ISO timestamp in `ReadResult.nextCursor`.
  `read()` honors `window.sinceCursor`, `window.after`, `window.before`, and `window.limit`.
- cadence: recent poll interval and reconcile interval are owned by the orchestrator.

## 8. Rate limits & pagination
- provider limits: default public and private REST API limits are 10,000 API calls per minute per app
  and 25,000 per minute per workspace. Intercom distributes the minute limit across 10 second windows.
- pagination: Search API pagination uses `pagination.per_page` and `pagination.starting_after`.
  Default page size is 20, max is 150.
- backoff: on 429, surface a typed provider error including status 429 so the orchestrator can retry
  after the `X-RateLimit-Reset` window.

## 9. Health check
- API: `GET /me` with the bearer token. 2xx maps to `HEALTHY`; 401/403 maps to `ACTION_REQUIRED`;
  429/5xx/network errors map to `ERROR`.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: sanctioned REST API and OAuth flow are used. The connector does not browser-drive
  Intercom.

## 11. Error / ACTION_REQUIRED conditions
- `TOKEN_EXPIRED`, `TOKEN_REVOKED`, `SCOPE_REVOKED`, `UNAUTHORIZED`, `FORBIDDEN` -> connector
  health returns `{ state: 'ACTION_REQUIRED' }`.
- `RATE_LIMITED`, `PROVIDER_ERROR`, `NETWORK_ERROR` -> connector health returns `{ state: 'ERROR' }`
  or read returns an `AppResult` error for retry.

## 12. Act semantics (if any actions)
- `N/A`. Intercom is read-only in this connector PR.

## 13. Test fixtures & golden cases
- recorded fixtures: inline fixture client in `intercom-connector.test.ts`.
- golden read cases: a `support.ticket` query returns one derived Intercom ticket record and a
  `nextCursor`.
- knownForbiddenStrings: raw names, emails, subject, message body fragments, and Intercom participant
  ids from the fixture.
- negative privacy fixture: a record leaking an email into `derived`, asserted by the privacy lint.

## 14. Open dependencies
- Provider provisioning is `NOT_STARTED`; real workspaces cannot connect until the Intercom app is
  registered and reviewed where required.
- This PR adds new `ExternalProvider`, `ProviderAccountKind`, and `CredentialType` enum values for
  Intercom, plus new Intercom OAuth platform credentials. Gate B stop reason:
  `new scope/secret/vault access: INTERCOM_CLIENT_ID / INTERCOM_CLIENT_SECRET and read_conversations`.
- `support.ticket` and `EpisodeKind.SUPPORT_TICKET` already exist on the foundation branch, so this PR
  does not add a new `ReadQuery` kind or a new `EpisodeKind`.
