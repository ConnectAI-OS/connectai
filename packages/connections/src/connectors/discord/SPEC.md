# Connector Spec: Discord

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard and returns derived `chat.thread` records only. It honors `query.window` and returns `nextCursor` from the injected Discord client.

## 1. Identity
- connectorId: `discord`
- displayName: `Discord`
- provider: `DISCORD`
- status: `BUILT`

## 2. Mechanism
- mechanism: `API`
- Sanctioned API exists?: `YES`, Discord API.
- Decision: use Discord OAuth2 user-token access only. No bot token, no bot install, and no browser automation.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`, authorization code flow for an authorizing Discord user.
- capabilities().scopes value: `messages.read`, `identify`, `guilds`.
- New scopes / new secrets / new vault access beyond standard?: `YES`, Discord application credentials and per-user OAuth tokens.
- Vault custody: per-user access and refresh tokens live only in the vault under `cred_<id>`. No bot token is used.
- Token refresh: standard OAuth refresh.

## 3b. Provider provisioning
- One-time platform app registration: create a Discord application, configure OAuth2 redirect URI, and request the `messages.read`, `identify`, and `guilds` scopes.
- Per-user onboarding: user signs in through Discord OAuth and grants the requested scopes.
- Preconditions / gating: the connector can read only messages visible to the authorizing user and only where Discord permits the `messages.read` scope. No server bot install is used.
- Approval / review lead time: `messages.read` may require Discord approval or route validation before production use.
- Provisioning status: `NOT_STARTED`.

## 4. Capabilities
- reads: `chat.thread`
- actions: `[]`
- mapping: `chat.thread -> CHAT_THREAD`

## 5. Record mapping
- Provider unit -> one LakeRecord: one channel thread, forum thread, or time-bucketed channel conversation.
- kind: `chat.thread`
- externalId: `guildId:channelId:threadOrBucketId`.
- occurredAt: first or latest message timestamp.
- participantsHash basis: transient Discord user ids, hashed and discarded.
- breadcrumb: `https://discord.com/channels/<guild>/<channel>/<message>`.
- derived text: non-verbatim summary of decisions, requests, blockers, or business signals.

## 6. Privacy mapping
- Derived durably: synthesized decisions, requests, risks, ownership, and status.
- Dropped after synthesis: raw message text, usernames, display names, emails, Discord user ids, channel message ids, and attachments.
- Confirm: harness fixtures assert forbidden raw strings are absent.

## 7. Sync / backfill
- incremental delta: per-channel last message id or timestamp cursor.
- cold-start window: recent selected-channel activity.
- backfill: older channel windows throttled by rate limit.
- cursor: serialized per-channel watermark returned as `nextCursor`.
- cadence: source-dependent polling by ingestion orchestrator.

## 8. Rate limits & pagination
- provider limits: Discord route-level and global API limits.
- pagination: before/after/around message id pagination.
- backoff: respect provider rate-limit reset headers.

## 9. Health check
- API: OAuth token probe plus route check for approved message-read access through injected client.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `MEDIUM`
- ToS notes: sanctioned OAuth/API only, but no-bot message access depends on Discord approval and route support for `messages.read`. No scraping or browser automation.

## 11. Error / ACTION_REQUIRED conditions
- Unauthorized OAuth token, missing `messages.read`, Discord approval failure, or a route rejecting user-token message reads maps to `ACTION_REQUIRED`.
- Provider throttling and 5xx map to `ERROR`.

## 12. Act semantics
- `N/A`, read-only MVP.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `discord-connector.test.ts`.
- golden read cases: guild channel thread.
- knownForbiddenStrings: raw message text, display names, and Discord user ids.
- negative privacy fixture: email address leak caught by privacy lint.

## 14. Open dependencies
- Live Discord OAuth client, callback handling, and provider approval or route validation for `messages.read` are required before real workspace activation.
- If Discord does not allow `messages.read` for the needed server-channel history route in production, the no-bot connector must remain blocked rather than falling back to a bot without explicit user approval.
- No new `ReadQuery` kind or `EpisodeKind` migration is needed.
