# Connector Spec: Notion (BUILT)

Full spec: `planning/specs/connector-platform/NOTION_CONNECTOR.md`. This is the in-tree summary for the
shipped connector. No em dashes.

## Identity
- connectorId: `notion`, provider: `NOTION`, status: **BUILT**
- mechanism: `API` (Notion ships a sanctioned REST API at https://api.notion.com; browser is forbidden
  by the never-browser-if-sanctioned-API rule)
- read kind: `document` -> persistence `EpisodeKind.DOCUMENT`, actions: none (read-only MVP)

## What this connector PR contains
- `ReadQuery` arm `document` added to `packages/connectors-core/src/types.ts` (the human-gated contract
  edit; a first-of-its-kind landing). Shares this file with the Granola PR (#40) and Slack PR (#45);
  whichever merges later resolves a trivial additive union conflict.
- `notion-connector.ts`: the `NotionConnector` (DI, synthesize-and-discard, a SINGLE `participantsHash`,
  optional `resolveParticipants`).
- `notion/transport.ts`: the live `NotionClient` over the REST API (POST /v1/search enumerates shared
  pages sorted last_edited_time descending, GET /v1/blocks/{id}/children pulls block text, GET
  /v1/users/me is the liveness probe). Bearer bot access_token. Sends the pinned `Notion-Version`
  header on every request. Honors the window, returns the max last_edited_time observed as `nextCursor`.
- `notion/server.ts`: `buildNotionConnector`, the vault-backed live factory (resolves a READY NOTION
  ProviderAccount, reads `cred_<id>`, wires the transport, registers under `notion`).
- `__tests__/notion-connector.test.ts`: the golden harness, offline, proves synthesize-and-discard.
- `ExternalProvider.NOTION` (+ `ProviderAccountKind.NOTION_WORKSPACE`) enum values + migration; `notion`
  ConnectorType seed.

## Capability-vs-scope model (the Notion deviation)
Notion does NOT use Google-style granular OAuth scopes. Access is the intersection of two things:
integration **capabilities** declared on the integration (Read content, the user-information tier, etc.)
and **per-page sharing** (the OAuth page-picker plus ongoing sharing in the Notion Connections UI). The
connector reports the granted integration capabilities as `capabilities().scopes`, for example
`["read_content", "read_user_no_email"]`, via `normalizeGrantedScopes`. Coverage is only the pages the
owner shared: empty coverage is a state, not an error (search returning empty keeps health HEALTHY).

## NO-EMAIL capability mandate (BINDING)
Notion's user-information capability has an optional "with email addresses" variant. Email is a FORBIDDEN
durable field. The integration MUST be registered with the **"User information without email addresses"**
capability. We resolve `created_by` / `last_edited_by` (and People-property ids) by hashing the user
**id** only: we never request, never fetch, and never receive `person.email`. Requesting the with-email
variant would pull a forbidden field into the transient synthesize-and-discard zone needlessly and is
prohibited for this connector (NOTION_CONNECTOR.md sections 6.3, 14).

## Data-source API model
On Notion API versions 2025-09-03 and later a database contains one or more **data sources**, and the
row-query surface moved from `POST /v1/databases/{id}/query` to `POST /v1/data_sources/{id}/query`. A
database row is itself a page, so it maps to a `document` LakeRecord exactly like any other page; the MVP
sweep enumerates rows-as-pages through `/v1/search` (object=page). The transport pins a Notion-Version
(default `2025-09-03`, overridable from `Connection.config.notion.notionVersion`) so block-tree shape is
stable and the data-source surface is the current one.

## Auth (OAuth, not key-paste)
- session kind: an OAuth-token credential holding a Notion bot `access_token` (and optional
  `refresh_token` / `botId`); `capabilities().scopes` = the granted Notion integration capabilities.
- New secrets/scopes beyond standard: NO bespoke auth (standard Notion OAuth 2.0 authorization-code
  flow, client id + secret + per-install bot token).
- Token model: public-integration bot tokens are long-lived. Newer Notion OAuth issues a refresh_token,
  but the connector treats the access_token as the credential and maps a 401 (revoked / integration
  removed / refresh failed) to ACTION_REQUIRED. There is NO timer-refresh loop in this connector.
- Vault custody: the access_token lives in the vault under `cred_<id>`; the db holds only the reference
  + the granted capabilities + the pinned Notion-Version (connection metadata).
- healthCheck pings `GET /v1/users/me`: 200 -> HEALTHY; 401 unauthorized / capability 403 ->
  ACTION_REQUIRED; transient 5xx / network -> ERROR; 429 stays HEALTHY (honor Retry-After).

## Provider provisioning (HUMAN, blocks ACTIVATION not merge)
- One-time platform app registration: register a Notion public integration at
  https://www.notion.so/my-integrations, obtain the OAuth client id + client secret, set the redirect
  URI.
- Capability model: enable **Read content** and **User information WITHOUT email addresses**. Do NOT
  enable Update content, Insert content, Insert comments (read-only MVP), and do NOT enable the
  with-email user variant.
- Page sharing: the owner shares pages / databases with the integration via the OAuth page-picker (and
  later in the Notion Connections UI). Coverage is owner-controlled and partial by design.
- Per-user onboarding: the owner runs the Notion OAuth 2.0 authorization-code exchange; the granted bot
  `access_token` is stored in the vault and a NOTION `ProviderAccount` is created.
- Provisioning status: **NOT_STARTED** (the OAuth onboarding endpoint is the remaining open item).

## Open items (not in this PR)
- An OAuth onboarding endpoint (apps/api) that runs the Notion authorization-code exchange, creates the
  NOTION `ProviderAccount` + vault credential, and records the granted capabilities + pinned version.
  The live factory and dev path are ready for it.
- A per-page sharing / coverage UI surface ("share more pages to widen the brain").
- 429 backoff is best-effort in the transport today (it surfaces `Retry-After`); the ingestion cadence
  scheduler owns honoring the ~3 rps per-token ceiling.

## Data limits / gotchas
- The `participantsHash` helper is unsalted and global, so it does NOT provide cross-workspace
  non-correlation (NOTION_CONNECTOR.md section 14). A per-workspace salt is a human-gated change to the
  shared helper, owned by the contract owner.
- `/v1/search` is eventually consistent: a freshly shared / created page can be briefly invisible. Do
  NOT infer deletion from search omission; sweeps overlap and re-emitting an unchanged page is
  idempotent downstream (same externalId + occurredAt).
