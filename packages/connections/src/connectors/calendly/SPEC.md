# Connector Spec: Calendly

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard: it returns a
`ReadResult` (`{ records, nextCursor }`) carrying derived `LakeRecord[]`, never raw provider text or
PII. Each record is derived text plus a `{ provider, externalId, permalink }` breadcrumb, `occurredAt`,
and a single opaque `participantsHash`. `read()` honors the optional `query.window`
(`{ sinceCursor, after, before, limit }`) and returns the advanced `nextCursor` from the injected
client. The dotted read `kind` is mapped to the `EpisodeKind` enum at the persistence boundary by the
ingestion orchestrator, not by the connector.

## 1. Identity
- connectorId: `calendly`
- displayName: `Calendly`
- provider (breadcrumb.provider): `CALENDLY`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, Calendly API v2, `https://api.calendly.com`
- Research sources:
  - `https://developer.calendly.com/getting-started`
  - `https://developer.calendly.com/authentication`
  - `https://developer.calendly.com/scopes`
  - `https://developer.calendly.com/track-and-report-on-all-scheduled-events-across-your-organization`
  - `https://developer.calendly.com/how-to-find-the-organization-or-user-uri`
  - `https://developer.calendly.com/api-docs/edca8074633f8-api-rate-limits`
- DECISION: Calendly has a sanctioned REST API and webhooks, so the connector must use the API.
  Browser automation is forbidden by the connector factory rule because a usable sanctioned API exists.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard` for public ConnectAI use. Personal access token is supported by
  Calendly for internal or single-account use, but ConnectAI should provision OAuth for customer
  accounts.
- capabilities().scopes value: `['scheduled_events:read', 'users:read']`
- New scopes / new secrets / new vault access beyond standard?: `YES`. This PR introduces a new
  provider connector that needs Calendly platform OAuth credentials and Calendly OAuth scopes. It uses
  the standard per-user token custody pattern, but the platform app credentials are new.
- Vault custody: platform `CALENDLY_CLIENT_ID` and `CALENDLY_CLIENT_SECRET` belong in the platform
  secrets store. Per-user access and refresh tokens live in the vault under `cred_<id>`; database rows
  hold only credential references and non-sensitive metadata. The connector receives an injected
  client, never a plaintext vault key.
- Token refresh: OAuth 2.1 access tokens should be refreshed through Calendly's token endpoint by the
  live factory. The current PR implements the pure connector and offline fixture harness only.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): create a Calendly OAuth application in the Calendly
  developer portal, configure ConnectAI redirect URI(s), request `scheduled_events:read` and
  `users:read`, obtain `client_id` and `client_secret`, and store the platform credentials in the
  platform vault or deployment secret manager. No code should commit these values.
- Per-user onboarding (what the USER does): ConnectAI redirects the user through Calendly OAuth
  consent. The user grants the requested scopes. For a temporary internal smoke test, an operator may
  generate a Calendly personal access token with equivalent scopes and store it as a per-user vaulted
  credential.
- Preconditions / gating: API access depends on the Calendly subscription and user role. The
  scheduled-events reporting docs call out owner/admin access for organization-wide reporting.
  Webhooks require paid premium subscriptions and above. This PR only polls scheduled events.
- Approval / review lead time: expected low, app registration is generally instant. Human owner must
  verify whether Calendly requires any review before production distribution.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'calendar.event' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `calendar.event -> CALENDAR_EVENT`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one Calendly scheduled event enriched with its event invitees.
- kind: `calendar.event`
- externalId RULE: use `scheduled_event.uuid`, falling back to the UUID parsed from the
  `scheduled_event.uri`.
- occurredAt: `scheduled_event.start_time`, parsed as a `Date`.
- participantsHash basis: Calendly host user URI, event guest emails, invitee URIs, invitee names, and
  invitee emails feed `hashParticipants()`. They are NOT durable as plaintext outside the hash (and are
  never placed on rawChunks).
- breadcrumb: `{ provider: 'CALENDLY', externalId: scheduled_event.uuid, permalink:
  scheduled_event.uri }`
- derived text: constrained scheduled-event summary from event status, start/end time, location kind,
  invitee count, active invitee count, and synthesized non-verbatim invitee context.

## 6. Privacy mapping (governed-raw) -- BINDING
Posture is GOVERNED-RAW DEFAULT (`.claude/rules/database.md` section 2): chunked raw provider content is
durable, but ONLY on the `rawChunks` carrier, and ONLY the human-readable, recall-bearing free text.
- Derived durably (in `derived`): meeting cadence facts such as scheduled or canceled status,
  non-verbatim relationship signal, invitee count, and scheduling context. No raw verbatim.
- Durable raw (on `rawChunks` only, token-windowed via `windowRawText`): the event name/title, invitee
  question/answer free text, and the human-readable location text (physical / phone / custom `location`
  string and the host's `additional_info`).
- NEVER on rawChunks (or any other field): invitee names, invitee emails, event guest emails, host
  display names / emails / user URIs (these feed only `participantsHash` + the synthesizer); per-record
  ids / URIs; timestamps; counters; statuses; and the conferencing `join_url` / integration `data` blob.
  EXCLUSION rationale for join_url/data: a Zoom/Meet/Teams `join_url` is a bearer capability URL and
  Zoom embeds an access password in it (`?pwd=<token>`); the integration `data` object can carry that
  same password. That is the secret-bearing-URL hazard (the Stripe-receipt-URL analogue), so URL
  components are excluded; the meeting kind is still captured non-secretly via `locationKind` in derived.
- Confirm: the emitted LakeRecord passes the privacy lint with `knownForbiddenStrings` covering event
  names, invitee names, invitee emails, guest emails, host URIs, and question answers; and a dedicated
  test asserts a `join_url` does not reach rawChunks while the location text does.

## 7. Sync / backfill
- incremental delta: the live client should map `query.window.sinceCursor` to the provider cursor or
  application-maintained watermark used by the Calendly transport.
- cold-start window: use `query.window.after` / `before`, or the `calendar.event` query's `timeMin` /
  `timeMax`, to bound scheduled events by start time.
- backfill: page older windows behind the scenes under a caller-provided `window.limit`.
- cursor: the injected client returns the advanced cursor as `ReadResult.nextCursor`. For Calendly
  this is expected to be either the next provider page token for a partial page or a max start/update
  watermark for an internally drained window, depending on the live transport strategy.
- cadence: poll recent scheduled events on the normal connector freshness cadence. Webhooks are a later
  optimization after provisioning.

## 8. Rate limits & pagination
- provider limits: Calendly's API reference documents user-based rate limiting and `429` responses
  with rate-limit reset headers. The referenced API rate-limit page should be rechecked during
  provisioning because exact limits can vary by plan and provider updates.
- pagination: scheduled events and invitees are paginated collection endpoints. Calendly uses page
  tokens and collection pagination; the live transport must drain pages within the requested window
  and return the advanced cursor.
- backoff: respect `429` by waiting for the provider reset or retry header when present, then retry
  with exponential backoff and jitter. Treat repeated 429s as transient provider errors, not
  ACTION_REQUIRED.

## 9. Health check
- API: call `GET /users/me` through the injected live client. Success maps to `{ state: 'HEALTHY' }`.
  Unauthorized, forbidden, or missing-scope errors map to `{ state: 'ACTION_REQUIRED' }`. Other
  provider/network errors map to `{ state: 'ERROR' }`.
- BROWSER layout health check: `N/A`, this is an API connector and browser automation is forbidden.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: uses sanctioned Calendly API v2 and OAuth/PAT bearer authentication. The
  never-browser-if-sanctioned-API rule is honored.

## 11. Error / ACTION_REQUIRED conditions
- `TOKEN_REVOKED`, `TOKEN_EXPIRED`, `CALENDLY_UNAUTHORIZED` -> `ACTION_REQUIRED`
- `CALENDLY_FORBIDDEN`, `CALENDLY_MISSING_SCOPE` -> `ACTION_REQUIRED`
- `CALENDLY_RATE_LIMITED` / HTTP 429 -> transient `ERROR` with retry/backoff
- `CALENDLY_PROVIDER_ERROR` / 5xx -> transient `ERROR`
- malformed scheduled-event item -> skip that item if it lacks a valid URI/start time

## 12. Act semantics (if any actions)
- N/A. Calendly is read-only in this PR. `act()` rejects every action kind with
  `CALENDLY_ACT_UNSUPPORTED`.

## 13. Test fixtures & golden cases
- recorded fixtures: inline synthetic provider-shape fixtures in
  `packages/connections/src/connectors/__tests__/calendly-connector.test.ts`
- golden read cases: `calendar.event` query with a bounded `window`, one scheduled event, one invitee,
  non-empty `nextCursor`, and non-empty `participantsHash`.
- knownForbiddenStrings: synthetic event title, invitee name, invitee email, guest email, host URI,
  and invitee question answer.
- negative privacy fixture: a `calendar.event` record with an invitee email leaked into `derived`,
  asserted caught by privacy lint rule `CONTAINS_EMAIL`.

## 14. Open dependencies
- No new `ReadQuery` kind is needed. This connector reuses `calendar.event`.
- No new `EpisodeKind` enum member or migration is needed. This maps to `CALENDAR_EVENT`.
- Live activation still needs provider onboarding outside this connector PR: `ExternalProvider`
  support for `CALENDLY`, OAuth route/config wiring, a vault-backed live Calendly client, and Calendly
  provider provisioning. Those are intentionally not included in this one-connector PR.
