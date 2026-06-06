# Connector Spec: Attio

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns a `ReadResult` (`{ records, nextCursor }`)
carrying `LakeRecord[]`. Under GOVERNED-RAW (database rules section 2) each record is derived text plus
breadcrumb plus one opaque `participantsHash` PLUS the record's human-readable raw token-windowed onto the
dedicated `rawChunks` substrate (the only field that carries raw). `read()` honors `query.window` and
returns the advanced `nextCursor`. The dotted read kind maps to `EpisodeKind` at the persistence
boundary.

## 1. Identity
- connectorId: `attio`
- displayName: `Attio`
- provider (breadcrumb.provider): `ATTIO`
- status: `BUILT`
- requested order: `10`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, https://docs.attio.com/rest-api/overview
- DECISION: Attio provides a public REST API over HTTPS. Browser automation is forbidden because the
  sanctioned API exists.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard` for ConnectAI multi-workspace use. Single-workspace access tokens
  exist for internal use, but OAuth is preferred by Attio for apps serving multiple workspaces:
  https://docs.attio.com/rest-api/guides/authentication
- capabilities().scopes value: `['object_configuration:read', 'record_permission:read',
  'list_entry:read', 'list_configuration:read']`
- New scopes / new secrets / new vault access beyond standard?: `YES`, Attio needs a new OAuth client
  and the Attio read scopes above.
- Vault custody: the secret lives in the vault under `cred_<id>`; the DB holds only the vault key. The
  connector receives a resolved access token via DI/live-factory, never the vault key.
- Token refresh: Attio's documented OAuth token response returns `access_token` and `token_type`.
  Health uses `POST https://app.attio.com/oauth/introspect`; inactive tokens map to ACTION_REQUIRED.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): In https://build.attio.com, create the ConnectAI app,
  enable OAuth, add redirect URI(s) such as `https://<api-host>/oauth/attio/callback`, copy
  `client_id` and `client_secret` to platform vault/config as `ATTIO_CLIENT_ID` and
  `ATTIO_CLIENT_SECRET`, and enable read scopes for object configuration, records, list entries, and
  list configuration. Attio's tutorial documents the OAuth toggle, redirect URIs, and scopes tabs:
  https://docs.attio.com/rest-api/tutorials/connect-an-app-through-oauth
- Per-user onboarding (what the USER does): Click Connect Attio and approve the OAuth connection.
- Preconditions / gating: The Attio workspace must allow installing the app and grant the configured
  read scopes. Deals may be optional in an Attio workspace, so the transport skips absent standard
  objects.
- Approval / review lead time: Unknown from official docs. Owner should verify whether a public Attio
  app listing or review is required before production launch.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'crm.record' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `crm.record -> CRM_RECORD`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one Attio record from selected CRM objects (`deals`, `companies`,
  `people`) with optional list-entry context.
- kind: `crm.record`
- externalId RULE: `<object_slug>:<record_id>`, for example `deals:<uuid>`.
- occurredAt: max of record `created_at`, value `active_from`/timestamp values, and list-entry
  `created_at` timestamps observed for that record.
- participantsHash basis: Attio record ids, object ids, list ids, entry ids, actor ids, and referenced
  record ids. No names or emails feed durable fields.
- breadcrumb: `{ provider: 'ATTIO', externalId, permalink: record.web_url }`
- derived text: constrained pipeline/relationship/status/count facts, synthesized (no raw copied in).

## 6. Privacy mapping (derived vs governed-raw) -- BINDING
Under GOVERNED-RAW (database rules section 2) raw is durable, but ONLY on `rawChunks`; every other field
stays derived/handle-only.
- Derived durably (in `derived`): pipeline/status presence, relationship-reference counts, list
  membership counts, timestamp activity, and high-level CRM object category (synthesized, no raw copied).
- Governed-raw durably (in `rawChunks` ONLY): record names, person/company names, emails, phone numbers,
  addresses, freeform notes, text fields, and per-value payloads, assembled by `collectRawText` (pure
  ids / system slugs / ISO timestamps excluded) and token-windowed via the shared `windowRawText`.
- Never durable anywhere: pure record/object/list/entry/actor ids, system slugs, raw ISO timestamps in
  the raw substrate (they are excluded by `collectRawText`).
- Confirm: emitted LakeRecords pass the privacy lint; the transport test proves the values-tree walk
  recovers human content onto `rawChunks` and excludes ids / slugs / timestamps.

## 7. Sync / backfill
- incremental delta: `window.sinceCursor` is interpreted as an ISO timestamp watermark. The transport
  reads bounded pages and skips records with `occurredAt <= sinceCursor`.
- cold-start window: caller supplies `window.after` and `window.limit`.
- backfill: use older `window.after`/`window.before` ranges and page limits.
- cursor: max observed `occurredAt` serialized as ISO and returned as `ReadResult.nextCursor`.
- cadence: use the generic connector sync cadence.

## 8. Rate limits & pagination
- provider limits: Official docs state 100 requests per second for reads, 25 requests per second for
  writes, and score-based rate limits on List records and List entries:
  https://docs.attio.com/rest-api/guides/rate-limiting
- pagination: List records uses limit/offset and defaults to 500. The general pagination guide covers
  limit/offset and cursor patterns: https://docs.attio.com/rest-api/guides/pagination
- backoff: 429 responses should honor `Retry-After`; this transport surfaces 429 as
  `ATTIO_RATE_LIMITED` for the scheduler to retry.

## 9. Health check
- API: `POST https://app.attio.com/oauth/introspect` with the bearer token. Active token is HEALTHY;
  inactive or unauthorized token is ACTION_REQUIRED; other provider faults are ERROR.
- BROWSER layout health check: N/A, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: Uses official OAuth and REST APIs only. Never-browser-if-sanctioned-API is honored.

## 11. Error / ACTION_REQUIRED conditions
- `ATTIO_UNAUTHORIZED`, `ATTIO_INACTIVE_TOKEN` -> ACTION_REQUIRED.
- `ATTIO_RATE_LIMITED`, `ATTIO_PROVIDER_ERROR` -> ERROR or retry by scheduler.
- Missing required OAuth scopes -> ACTION_REQUIRED once surfaced by Attio as 401/403.

## 12. Act semantics (if any actions)
- N/A. Attio connector is read-only.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `packages/connections/src/connectors/__tests__/attio-connector.test.ts`.
- golden read cases: one `crm.record` read with a deal-like fixture, status/list/relationship facts,
  and `nextCursor`.
- knownForbiddenStrings: raw deal name, person name, email, phone, address, and note.
- negative privacy fixture: an email leaked into `derived`, asserted caught by privacy lint.

## 14. Open dependencies
- Depends on PR #72 for `crm.record` `ReadQuery` and `EpisodeKind.CRM_RECORD` foundation.
- Provider provisioning is not started. Production activation needs the Attio OAuth app and platform
  credentials in vault/config.
- Attio docs do not show a refresh-token response for OAuth. If Attio later documents refresh tokens,
  token custody should be upgraded to refresh on demand.
