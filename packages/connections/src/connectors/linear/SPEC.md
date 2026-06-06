# Connector Spec: Linear

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns a `ReadResult` (`{ records, nextCursor }`) of
`LakeRecord[]`. Posture is GOVERNED-RAW (database rules section 2): each record carries synthesized
derived text, a `breadcrumb`, a single opaque `participantsHash`, AND the human-readable raw (issue
title + description + comment bodies) token-windowed onto `rawChunks`, the durable retrieval substrate.
Raw is allowed THERE and nowhere else: every NON-`rawChunks` field stays derived / handle-only. Raw
Linear labels, team/user/project/cycle names, per-comment ids, user display names / emails, and URLs
other than the issue breadcrumb permalink never appear on any field (they are transient synthesizer
context only and are excluded from `rawText` as well as from non-`rawChunks` fields).

`read()` honors `query.window` (`sinceCursor`, `after`, `before`, `limit`) and returns an updated-at
watermark as `nextCursor`. The dotted read kind `issue.item` maps to
`EpisodeKind.ISSUE_TRACKER_ITEM` at the persistence boundary by the ingestion orchestrator, not by the
connector. This branch depends on PR #72 for that foundation.

## 1. Identity
- connectorId: `linear`
- displayName: `Linear`
- provider (breadcrumb.provider): `LINEAR`
- status: `BUILT`

## 2. Mechanism
- mechanism: `API`
- Sanctioned API exists?: `YES`, Linear's public GraphQL API at `https://api.linear.app/graphql`.
- DECISION: use the sanctioned GraphQL API. Browser automation is rejected because Linear provides a
  documented API, OAuth 2.0, personal API keys for scripts, pagination, rate limits, and webhooks.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard` for production. `API_KEY_PASTE` is supported only for internal smoke
  via a vaulted credential payload explicitly marked `authMode: "api_key"`.
- capabilities().scopes value: `["read"]` for OAuth; `["api_key"]` for key-paste smoke.
- New scopes / new secrets / new vault access beyond standard?: `YES`, Linear needs platform
  `LINEAR_CLIENT_ID` / `LINEAR_CLIENT_SECRET` and per-workspace `LINEAR_OAUTH` vault payloads.
- Vault custody: platform client credentials live in the provider/platform secret store. Per-workspace
  OAuth tokens live only in the vault under `cred_<id>`; DB rows hold credential references and
  non-sensitive metadata only.
- Token refresh: Linear OAuth access tokens expire after 24 hours and must be refreshed through
  `POST https://api.linear.app/oauth/token` with the stored refresh token.

## 3b. Provider provisioning
- One-time platform app registration (OAUTH): human founder/operator creates a Linear OAuth2 app in
  Linear application settings, configures production and staging redirect URI(s)
  (`/oauth/linear/callback`), requests the exact `read` scope only, records `LINEAR_CLIENT_ID` and
  `LINEAR_CLIENT_SECRET` in the platform secret store, and verifies token refresh in staging.
- Per-user onboarding: user clicks Connect Linear, consents to `read`, and the callback vaults
  `{ provider, accessToken, refreshToken, expiresAt, scopes, organizationId, organizationUrlKey? }`.
- Preconditions / gating: normal Linear workspace access. Personal API keys are optional internal smoke
  only and may be disabled by workspace admins. Production OAuth activation requires the platform app to
  be registered and redirect URI(s) to match.
- Approval / review lead time: expected instant unless Linear app distribution/review is required by the
  operator's rollout plan. Human owner submits and validates.
- Provisioning status: `NOT_STARTED`. Code merge does not make Linear live. Real workspace activation is
  blocked until provider provisioning and human smoke testing are complete.

## 4. Capabilities
- reads: `[ "issue.item" ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `issue.item -> ISSUE_TRACKER_ITEM`

## 5. Record mapping
- Provider unit -> one LakeRecord: one Linear `Issue`, including comments and project/cycle/team context.
- kind: `issue.item`
- externalId RULE: Linear `Issue.id`, the episode-unit id. `identifier` such as `ENG-123` is transient
  synthesizer context only.
- occurredAt: `updatedAt` when present, otherwise `createdAt`.
- participantsHash basis: Linear user ids from creator, assignee, and comment authors feed
  `hashParticipants()` and are discarded. No display names or emails are queried or returned.
- breadcrumb: `{ provider: "LINEAR", externalId: issue.id, permalink: issue.url }`.
- derived text: non-verbatim synthesis of issue status, priority, project/cycle context, blocker/risk
  signals, and discussion state.

## 6. Privacy mapping (GOVERNED-RAW, database rules section 2)
- Derived durably: synthesized status/progress/risk/blocker summary, priority/estimate class, and
  project/cycle/team relationship in non-name form.
- Durable raw (on `rawChunks` ONLY): the human-readable issue title, description, and comment bodies,
  cleaned + token-windowed via the shared `windowRawText` (allowed durable: chunked raw provider
  content). This is the retrieval substrate, not a non-`rawChunks` field.
- Never persisted on any field: label names, team/project/cycle names, user names, user emails, per-
  comment ids, and any verbatim issue/comment text outside `rawChunks`. These stay transient synthesizer
  context and are excluded from `rawText` as well.
- Confirm: golden harness fixtures include forbidden raw strings and a negative privacy case. The
  governed-raw test proves the title + description + comment bodies reconstruct from `rawChunks` (seq
  contiguous from 0) yet appear on no non-`rawChunks` field, and the transport-to-connector test proves
  the real GraphQL assembler (not an injected `rawText`) feeds those recoverable chunks.

## 7. Sync / backfill
- incremental delta: query `issues(orderBy: updatedAt, filter: { updatedAt: { gt: sinceCursor } })`.
- cold-start window: query `updatedAt.gte = window.after` and optional `updatedAt.lte = window.before`.
- backfill: bounded older windows orchestrated by the existing sync loop; transport drains GraphQL pages
  within each requested window and honors `window.limit`.
- cursor: ISO `updatedAt` watermark, max updatedAt observed across emitted issues, returned as
  `ReadResult.nextCursor`.
- cadence: production should prefer Linear webhooks for recent updates; polling is bounded and should be
  kept conservative because Linear discourages heavy polling.

## 8. Rate limits & pagination
- provider limits: Linear uses request and complexity rate limits. OAuth apps are documented at 5,000
  requests per user/app user per hour and 2,000,000 complexity points per user/app user per hour, with
  a 10,000 maximum complexity for a single query.
- pagination: Relay-style cursor pagination with `first` / `after`, `pageInfo.hasNextPage`, and
  `pageInfo.endCursor`. Default page size is 50; transport explicitly sets a page size and comment page
  size.
- backoff: `RATELIMITED` GraphQL errors map to `LINEAR_RATELIMITED` with status hint 429 so the caller
  can back off and retry.

## 9. Health check
- API: `viewer { id }` over GraphQL proves token validity. `LINEAR_UNAUTHORIZED`, `LINEAR_FORBIDDEN`, or
  `LINEAR_SCOPE_MISSING` maps to `{ state: "ACTION_REQUIRED" }`; other provider/network errors map to
  `{ state: "ERROR" }`.
- BROWSER layout health check: N/A. Browser mechanism is rejected.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: uses sanctioned GraphQL/OAuth/API-key surfaces and bounded polling. Browser automation is
  not used.

## 11. Error / ACTION_REQUIRED conditions
- `LINEAR_UNAUTHORIZED`, `LINEAR_FORBIDDEN`, `LINEAR_SCOPE_MISSING` -> `ACTION_REQUIRED`.
- `LINEAR_RATELIMITED` -> transient provider error / retry with backoff.
- `LINEAR_PROVIDER_ERROR`, malformed GraphQL response, network error -> transient `ERROR`.
- Missing/unreadable vault credential or non-READY ProviderAccount -> build-time `AppResult` error.

## 12. Act semantics
- N/A. Linear is read-only in MVP and advertises no action kinds.

## 13. Test fixtures & golden cases
- recorded fixtures: inline synthetic/redacted fixtures in
  `packages/connections/src/connectors/__tests__/linear-connector.test.ts` and
  `linear-transport.test.ts`. No real provider data is committed.
- golden read cases: `read({ kind: "issue.item", workspaceId, providerAccountId })` returns one
  governed-raw `LakeRecord` (raw title/description/comments on `rawChunks` only) plus `nextCursor`.
- knownForbiddenStrings: synthetic raw label, user ids, names, and email (the title/description/comment
  bodies are governed raw and are asserted recoverable from `rawChunks`, absent from non-`rawChunks`
  fields, not blanket-forbidden).
- negative privacy fixture: a derived string containing an email is rejected by the privacy lint, and a
  raw comment planted into `derived` reds a `VERBATIM_LEAK`.
- end-to-end fixture: the real GraphQL transport feeding the connector yields `rawChunks` from which the
  fixture issue title + description + comment body reconstruct (proves the transport raw-assembler is
  exercised, not bypassed by an injected `rawText`).

## 14. Open dependencies
- Stacked on PR #72: requires `ReadQuery.kind = "issue.item"`, `EpisodeKind.ISSUE_TRACKER_ITEM`, and
  ingestion mapping already present on `codex/connector-platform-foundation-kinds`.
- Provider provisioning is `NOT_STARTED`.
- The connector is not live until Linear OAuth app registration, vault secret setup, and human staging
  smoke tests are complete.
