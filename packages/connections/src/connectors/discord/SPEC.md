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
- Decision: use Discord OAuth2 plus bot install. Browser automation is forbidden because sanctioned APIs exist.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH non-standard`, app OAuth plus bot token and guild install permissions.
- capabilities().scopes value: `bot`, `identify`, `guilds`.
- New scopes / new secrets / new vault access beyond standard?: `YES`, Discord application credentials and bot token.
- Vault custody: per-connection access material and bot token references live only in the vault.
- Token refresh: standard OAuth refresh where used. Bot token rotation is provider-console managed.

## 3b. Provider provisioning
- One-time platform app registration: create a Discord application, configure OAuth2 redirect URI, create bot, enable required privileged intents if message content is required, and vault the bot token.
- Per-user onboarding: workspace admin installs the app into selected guilds and grants channel permissions.
- Preconditions / gating: bot must have access to selected channels. Message Content Intent may require approval depending on bot scale and use.
- Approval / review lead time: instant for small/internal installs, potentially longer if privileged intent verification is required.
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
- API: bot identity or guild/channel permission probe through injected client.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: sanctioned API and bot install only. No scraping or browser automation.

## 11. Error / ACTION_REQUIRED conditions
- Unauthorized bot token, missing permissions, guild removal, or disabled privileged intent maps to `ACTION_REQUIRED`.
- Provider throttling and 5xx map to `ERROR`.

## 12. Act semantics
- `N/A`, read-only MVP.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `discord-connector.test.ts`.
- golden read cases: guild channel thread.
- knownForbiddenStrings: raw message text, display names, and Discord user ids.
- negative privacy fixture: email address leak caught by privacy lint.

## 14. Open dependencies
- Live Discord client, bot install UI, selected-channel configuration, and provider provisioning are required before real workspace activation.
- No new `ReadQuery` kind or `EpisodeKind` migration is needed.
