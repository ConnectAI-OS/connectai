# Connector Spec: Discord

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns derived `chat.thread` records and, under GOVERNED-RAW, carries the channel message content on the dedicated `rawChunks` field (durable retrieval substrate) and nowhere else. It honors `query.window` and returns `nextCursor` (a per-channel message-id watermark) from the injected Discord client.

## 1. Identity
- connectorId: `discord`
- displayName: `Discord`
- provider: `DISCORD`
- status: `BUILT`

## 2. Mechanism
- mechanism: `API`
- Sanctioned API exists?: `YES`, Discord REST API (`https://discord.com/api/v10`).
- Decision: use a **BOT TOKEN** (`Authorization: Bot <token>`). Discord USER OAuth cannot read channel message history over REST (the `messages.read` user scope only covers the authorizing user's own DMs in narrow, gated cases, not server channel history), so the connector authenticates as a bot and reads message history from the channels the bot can access. No browser automation.

## 3. Auth model
- session kind: `STATIC_CREDENTIAL` (bot token), paste-onboarded (the Granola key-paste analogue).
- auth requirement: a Discord **bot token**, plus the **Message Content intent** enabled on the Discord application (without it, message `content` arrives empty for messages not mentioning the bot).
- capabilities().scopes value: `bot`, `message-content-intent`, `read-message-history` (bot capability requirements surfaced for parity; these are NOT OAuth scopes).
- New secrets / new vault access?: `YES`, a Discord bot token (CredentialType `DISCORD_BOT`).
- Vault custody: the bot token lives only in the vault under `cred_<id>`, payload `{ provider: 'discord', botToken, guildIds?, channelIds? }`. The DB row holds metadata only, never the token.
- Token refresh: none. The bot token is a static credential; `healthCheck()` pings `GET /users/@me` to confirm it is still valid.

## 3b. Provider provisioning (human, one-time)
1. Create a Discord application at the Discord Developer Portal and add a **Bot** to it.
2. Under the bot settings, enable the **Message Content intent** (Privileged Gateway Intents). This is required for the bot to receive message bodies; it is human provisioning ConnectAI cannot perform.
3. Copy the **bot token** (Bot, Reset Token).
4. Invite the bot to the server (guild) with the **Read Messages/View Channels** and **Read Message History** permissions (OAuth2 URL Generator, scope `bot`).
5. In ConnectAI, paste the bot token via `POST /connections/discord` (optionally with a `channelIds` or `guildIds` allowlist).
- Provisioning status: bot token paste is automated; creating the app, enabling the Message Content intent, and inviting the bot are human steps. `NOT_STARTED` for any given workspace until the owner pastes a token.

## 4. Capabilities
- reads: `chat.thread`
- actions: `[]`
- mapping: `chat.thread -> CHAT_THREAD`

## 5. Record mapping
- Provider unit -> one LakeRecord: one channel's message window (one `chat.thread` per channel per read pass).
- kind: `chat.thread`
- externalId: `guildId:channelId:bucket`, where `bucket` is the ISO date of the latest message (a stable per-channel key that distinguishes day-over-day reads).
- occurredAt: latest message timestamp (derived from the message snowflake).
- participantsHash basis: author Discord user ids, hashed by the connector. Usernames / display names are dropped; member emails are never fetched.
- breadcrumb: `https://discord.com/channels/<guild>/<channel>`.
- rawText (GOVERNED-RAW, `rawChunks` only): the channel's message `content` values joined.
- derived text: non-verbatim summary of decisions, requests, blockers, or business signals.

## 6. Privacy mapping (GOVERNED-RAW, `.claude/rules/database.md` section 2)
- Durable on `rawChunks` ONLY: raw Discord message text (token-windowed via the shared `windowRawText`).
- Durable elsewhere: the synthesized derived line, the `{ provider, externalId, permalink }` breadcrumb, and a single opaque `participantsHash` over author user ids.
- NEVER on any non-`rawChunks` field: raw message text, usernames, display names, member emails (never fetched), Discord user ids, channel message ids, or attachments.
- Secrets: the bot token is used only in the request `Authorization` header; it never appears in `rawText`, handles, permalinks, logs, or any returned field (asserted in `discord-transport.test.ts`).

## 7. Sync / backfill
- read model: when the connect step captured a `channelIds` allowlist, the transport reads exactly those channels (resolving each channel's guild via `GET /channels/{id}`). Otherwise it enumerates the bot's guilds (`GET /users/@me/guilds`, optionally filtered to a `guildIds` allowlist) -> text channels (`GET /guilds/{id}/channels`) -> messages (`GET /channels/{id}/messages`).
- incremental delta: a per-channel watermark encoded `channelId:messageId`, returned as `nextCursor` and honored on the next pass via `?after`.
- cold-start window: newest messages paged via `?before` up to a bounded page count.
- window: `window.sinceCursor` (the watermark) takes precedence over `window.after` (translated to a synthetic snowflake); `window.limit` caps total messages.

## 8. Rate limits & pagination
- provider limits: Discord route-level and global limits; `429` carries `retry_after` (and a `Retry-After` header).
- pagination: `?before` / `?after` message-id pagination, page size 100.
- backoff: `429` is retried with a bounded backoff honoring `retry_after` (capped, bounded retry count) before surfacing the error.

## 9. Health check
- API: `GET /users/@me` confirms the bot token is valid (does not require the Message Content intent).
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `MEDIUM`
- ToS notes: sanctioned bot API only, no scraping or browser automation. The bot must be explicitly invited to a server by an admin, and the Message Content intent is a deliberate, owner-enabled capability.

## 11. Error / ACTION_REQUIRED conditions
- Invalid bot token (`401` -> `DISCORD_UNAUTHORIZED`), missing permissions (`403` -> `DISCORD_FORBIDDEN`), or missing intent maps to `ACTION_REQUIRED` (reconnect the token, enable the Message Content intent, or grant Read Message History).
- A `403` on a single channel is skipped (the bot cannot see that channel) rather than failing the whole read.
- Provider throttling (`429`) is retried with backoff; persistent throttling and `5xx` map to `ERROR`.

## 12. Act semantics
- `N/A`, read-only.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `discord-connector.test.ts`; mock-HTTP fetcher fixtures in `discord-transport.test.ts` (guilds/channels/messages JSON).
- golden read cases: guild channel thread (enumeration) and configured channel allowlist.
- transport assertions: rawText assembly, `?after`/`?before` window + watermark, `window.limit` cap, `429` retry_after backoff, and that the bot token never appears in any returned field.
- knownForbiddenStrings: raw message text, display names, and Discord user ids.

## 14. Open dependencies / deferred
- Human provisioning: creating the Discord app, enabling the Message Content intent, and inviting the bot with Read Message History are owner steps (cannot be automated).
- The Message Content intent is required for non-mention message bodies; a workspace that does not enable it will ingest empty message content (documented, surfaces as low-recall rather than an error).
- No new `ReadQuery` kind or `EpisodeKind` migration is needed (`chat.thread` already exists).
