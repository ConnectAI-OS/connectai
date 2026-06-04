# Connector Spec: Slack (BUILT)

Full spec: `planning/specs/connector-platform/SLACK_CONNECTOR.md`. This is the in-tree summary for the
shipped connector. No em dashes.

## Identity
- connectorId: `slack`, provider: `SLACK`, status: **BUILT**
- mechanism: `API` (Slack ships a sanctioned Web API at https://slack.com/api; browser is forbidden by
  the never-browser-if-sanctioned-API rule)
- read kind: `chat.thread` -> persistence `EpisodeKind.CHAT_THREAD`, actions: none (read-only MVP)

## What this connector PR contains
- `ReadQuery` arm `chat.thread` added to `packages/connectors-core/src/types.ts` (the human-gated
  contract edit; reviewed in this PR, a first-of-its-kind landing). Shares this file with the Granola
  PR; whichever merges second resolves a trivial additive union conflict.
- `slack-connector.ts`: the `SlackConnector` (DI, synthesize-and-discard, single `participantsHash`,
  optional `resolveParticipants`).
- `slack/transport.ts`: the live `SlackClient` over the Web API (conversations.list ->
  conversations.history / conversations.replies -> chat.getPermalink, auth.test probe). Bearer xoxb /
  xoxp token. Honors the M3 window, returns the advanced per-channel ts watermark (serialized) as
  `nextCursor`. Defaults to the non-Marketplace 15-object page cap; DMs / private channels opt-in.
- `slack/server.ts`: `buildSlackConnector`, the vault-backed live factory (resolves a READY SLACK
  ProviderAccount, reads `cred_<id>`, wires the transport, registers under `slack`).
- `__tests__/slack-connector.test.ts`: the golden harness, offline, proves synthesize-and-discard.
- `ExternalProvider.SLACK` (+ `ProviderAccountKind.SLACK_CHANNEL`) enum values + migration; `slack`
  ConnectorType seed.

## Auth (OAuth, not key-paste)
- session kind: `OAUTH_TOKEN` row holding a Slack OAuth v2 bot (`xoxb-`) or user (`xoxp-`) token;
  `capabilities().scopes` = the granted Slack OAuth scopes.
- New secrets/scopes beyond standard: NO bespoke auth (standard Slack OAuth v2 client id + secret +
  per-install token). Read scopes: `channels:read`, `channels:history`, `users:read` (MVP), plus
  `groups:*` / `im:*` / `mpim:*` for opt-in private channels and DMs. `chat:write` is post-MVP only.
- Token model: Slack bot/user tokens do NOT expire on a timer (no refresh). They stay valid until the
  install is revoked, so there is NO refresh loop. Revocation surfaces as `invalid_auth` /
  `token_revoked` / `account_inactive` and drives ACTION_REQUIRED.
- Vault custody: the token lives in the vault under `cred_<id>`; the db holds only the reference + the
  granted scopes + the opt-in conversation config (connection metadata).
- healthCheck pings `auth.test`: ok -> HEALTHY; `invalid_auth` / `token_revoked` / `account_inactive` /
  `missing_scope:*` -> ACTION_REQUIRED; transient fault -> ERROR.

## Provider provisioning (HUMAN, blocks ACTIVATION not merge)
- One-time platform app registration: register a Slack app at https://api.slack.com/apps, configure
  OAuth v2 with the read scopes above, set the redirect URL, and obtain the client id + client secret
  (the ConnectAI Slack app credentials).
- Per-user onboarding: the owner runs the Slack OAuth v2 install (`oauth.v2.access`); the granted
  `xoxb` / `xoxp` token is stored in the vault and a SLACK `ProviderAccount` is created.
- Rate-limit / Marketplace note: non-Marketplace apps are throttled to **1 request/min, limit capped
  at 15 objects** on `conversations.history` (effective 2025-05-29 for new installs, 2026-03-03 for
  existing). Marketplace-listed apps keep Tier 3 (50+ req/min). Open decision: pursue a Marketplace
  listing (restores Tier 3) versus operating within the stricter ceiling. The transport defaults its
  page size to the 15-object cap so it stays within the stricter regime by default.
- Provisioning status: **NOT_STARTED** (the OAuth onboarding endpoint is the remaining open item).

## Open items (not in this PR)
- An OAuth onboarding endpoint (apps/api) that runs the Slack `oauth.v2.access` exchange, creates the
  SLACK `ProviderAccount` + vault credential, and records the granted scopes + opt-in conversation
  config. This is product/route work overlapping the MVP UI surface; flagged for follow-up. The live
  factory and dev path are ready for it.
- A connection-setup UI for the opt-in private-channel / DM config (`conversationTypes`).
- 429 backoff is best-effort in the transport today (it surfaces `Retry-After`); the ingestion loop's
  cadence scheduler owns honoring the per-channel-per-minute ceiling.

## Data limits / gotchas
- The `participantsHash` helper is unsalted and global, so it does NOT provide cross-workspace
  non-correlation (SLACK_CONNECTOR.md section 14). A per-workspace salt is a human-gated change to the
  shared helper, owned by the contract owner.
- `users:read` resolves a Slack user id to a human-readable derived label; without it members resolve
  by hashed user id only. The display name + email `users.info` returns are transient (hashed then
  dropped), never durable.
