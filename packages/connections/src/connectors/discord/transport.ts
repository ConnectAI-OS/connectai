// The live DiscordClient over Discord's REST API (https://discord.com/api/v10), authenticated as a Bot.
// Discord user OAuth cannot read channel message history over REST, so the connector reads as a Bot
// (Authorization: Bot <token>) from the channels the bot can access. The bot token is injected by the
// live factory (read from the vault); this transport never reads the vault and never logs the token.
//
// READ MODEL: when the connect step captured a channelIds allowlist, the transport reads exactly those
// channels. Otherwise it enumerates the bot's guilds (GET /users/@me/guilds, optionally filtered to a
// guildIds allowlist) -> text channels (GET /guilds/{id}/channels) -> messages (GET
// /channels/{id}/messages). One DiscordThread per channel, externalId = guildId:channelId:bucketId.
//
// PRIVACY (GOVERNED-RAW, database rules section 2): the transport supplies DiscordThread.rawText (the
// joined message contents) for the connector to window onto the durable rawChunks substrate, and
// participantHandles = opaque author user ids (the connector hashes them). Author display names /
// usernames are dropped; member emails are NEVER fetched. The bot token appears only in the request
// header, never in rawText, handles, permalinks, or any returned field.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { DiscordClient, DiscordThread } from "../discord-connector.js";

const DISCORD_API_BASE = "https://discord.com/api/v10";
// Discord caps a single /messages page at 100.
const MESSAGE_PAGE_SIZE = 100;
// Bound the per-channel backfill so a high-traffic channel cannot loop unbounded on one read pass.
// window.limit (when set) still caps the result well before this.
const MAX_MESSAGE_PAGES = 20;
// Discord text-channel type ids that carry readable message history.
//   0  = GUILD_TEXT, 5 = GUILD_ANNOUNCEMENT, 10/11/12 = threads, 15 = GUILD_FORUM (read via threads)
const READABLE_CHANNEL_TYPES = new Set([0, 5, 10, 11, 12]);
// Bounded backoff for 429s so a rate-limited read pass yields rather than spins.
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_BACKOFF_MS = 10_000;

type Fetcher = typeof fetch;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}
function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// A Discord snowflake encodes its creation time in the high bits: ms = (id >> 22) + DISCORD_EPOCH.
// Used to derive a message timestamp without trusting the (also-present) ISO field, and to compare a
// message id against a date watermark for the window lower bound.
const DISCORD_EPOCH_MS = 1_420_070_400_000;
function snowflakeToDate(id: string): Date | null {
  if (!/^\d+$/.test(id)) return null;
  try {
    const ms = Number(BigInt(id) >> 22n) + DISCORD_EPOCH_MS;
    return Number.isFinite(ms) ? new Date(ms) : null;
  } catch {
    return null;
  }
}
function dateToSnowflake(date: Date): string {
  const ms = date.getTime();
  if (!Number.isFinite(ms) || ms <= DISCORD_EPOCH_MS) return "0";
  return ((BigInt(ms - DISCORD_EPOCH_MS) << 22n)).toString();
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createDiscordTransport(args: {
  botToken: string;
  // Optional allowlist of guilds to enumerate. When omitted, every guild the bot is in is enumerated.
  guildIds?: string[];
  // Optional allowlist of channel ids to read directly. When present, takes precedence over guild
  // enumeration: the transport reads exactly these channels and skips the guild/channel discovery.
  channelIds?: string[];
  fetcher?: Fetcher;
}): DiscordClient {
  const apiBase = process.env["DISCORD_API_URL"] ?? DISCORD_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const guildAllow = args.guildIds && args.guildIds.length > 0 ? new Set(args.guildIds) : null;
  const channelAllow =
    args.channelIds && args.channelIds.length > 0 ? args.channelIds.slice() : null;

  function authHeaders(): Record<string, string> {
    // The ONLY place the bot token is used: the request header. Never logged, never returned.
    return { authorization: `Bot ${args.botToken}`, accept: "application/json" };
  }

  function classify(status: number): string {
    if (status === 401) return "DISCORD_UNAUTHORIZED";
    if (status === 403) return "DISCORD_FORBIDDEN";
    if (status === 429) return "DISCORD_RATE_LIMITED";
    return "DISCORD_PROVIDER_ERROR";
  }

  // GET a Discord path with bounded 429 backoff. Honors the Retry-After header (seconds) and the JSON
  // `retry_after` body (seconds), capped, retried a bounded number of times before surfacing the 429.
  async function getJson(path: string): Promise<AppResult<unknown>> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetcher(`${apiBase}${path}`, { headers: authHeaders() });
      } catch (cause) {
        return err({
          code: "DISCORD_PROVIDER_UNREACHABLE",
          message: cause instanceof Error ? cause.message : "Discord fetch failed",
          statusHint: 502,
        });
      }

      if (response.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const body = await response.clone().json().catch(() => null);
        const retryAfterHeader = Number(response.headers.get("retry-after"));
        const retryAfterBody = asNumber(asRecord(body).retry_after);
        const seconds = Number.isFinite(retryAfterHeader)
          ? retryAfterHeader
          : retryAfterBody ?? 1;
        const waitMs = Math.min(Math.max(0, seconds * 1000), MAX_BACKOFF_MS);
        await sleep(waitMs);
        continue;
      }

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        return err({
          code: classify(response.status),
          message: `Discord request failed (HTTP ${response.status})`,
          statusHint: response.status,
        });
      }
      return ok(data);
    }
  }

  // Resolve the per-channel lower bound. window.sinceCursor is a persisted per-channel watermark that
  // we encode as `channelId:messageId` (see nextCursor below); window.after is a date fallback that we
  // translate to a synthetic snowflake. A bare message-id sinceCursor is honored as-is.
  function lowerBoundMessageId(
    channelId: string,
    window: ReadWindow | undefined,
  ): string | undefined {
    const sinceCursor = window?.sinceCursor;
    if (sinceCursor) {
      // Encoded form `channelId:messageId`: only applies to its own channel.
      const sep = sinceCursor.indexOf(":");
      if (sep > 0) {
        const cur = sinceCursor.slice(0, sep);
        const id = sinceCursor.slice(sep + 1);
        if (cur === channelId && /^\d+$/.test(id)) return id;
      } else if (/^\d+$/.test(sinceCursor)) {
        return sinceCursor;
      }
    }
    if (window?.after) return dateToSnowflake(window.after);
    return undefined;
  }

  // Read message history for one channel into a DiscordThread. Pages newest-first via ?before, bounded
  // by the lower-bound message id (?after semantics) and MAX_MESSAGE_PAGES. Returns undefined when the
  // channel yields no readable messages in the window (the caller skips it).
  async function readChannelThread(
    guildId: string,
    channelId: string,
    window: ReadWindow | undefined,
  ): Promise<AppResult<{ thread: DiscordThread; highestId?: string } | undefined>> {
    const afterId = lowerBoundMessageId(channelId, window);
    const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

    const parts: string[] = [];
    const handles = new Set<string>();
    let latest: Date | null = null;
    let highestId: string | undefined; // the newest (max) message id seen, for the watermark
    let messageCount = 0;
    let before: string | undefined;

    for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
      const params = new URLSearchParams();
      params.set("limit", String(MESSAGE_PAGE_SIZE));
      // When backfilling from a watermark, ?after pages oldest-first FROM the watermark; otherwise we
      // page newest-first via ?before. We use ?after when we have a lower bound so a watermark advances
      // forward, and ?before for a cold backfill.
      if (afterId && !before) {
        params.set("after", afterId);
      } else if (before) {
        params.set("before", before);
      }
      const res = await getJson(`/channels/${channelId}/messages?${params.toString()}`);
      if (!res.ok) {
        // A channel the bot cannot read (403) is skipped rather than failing the whole pass.
        if (res.error.code === "DISCORD_FORBIDDEN") return ok(undefined);
        return res;
      }
      const messages = asArray(res.data);
      if (messages.length === 0) break;

      let oldestIdThisPage: string | undefined;
      for (const raw of messages) {
        const msg = asRecord(raw);
        const id = asString(msg.id);
        if (!id) continue;
        oldestIdThisPage = id; // messages arrive newest-first, so the last is the oldest
        const content = asString(msg.content);
        if (content) parts.push(content);
        // participantHandles: opaque author user ids only (hashed by the connector). Display name /
        // username are intentionally dropped; member emails are never fetched.
        const authorId = asString(asRecord(msg.author).id);
        if (authorId) handles.add(authorId);
        messageCount += 1;

        const occurred =
          snowflakeToDate(id) ??
          (isValidDate(asString(msg.timestamp)) ? new Date(asString(msg.timestamp)) : null);
        if (occurred && (!latest || occurred > latest)) latest = occurred;
        if (!highestId || BigInt(id) > BigInt(highestId)) highestId = id;

        if (cap && messageCount >= cap) break;
      }

      if (cap && messageCount >= cap) break;
      if (messages.length < MESSAGE_PAGE_SIZE) break;
      // Page older with ?before from the oldest id on this page. Only used in the cold-backfill path;
      // in the ?after watermark path Discord already returns up to the newest, so a single page covers
      // the common incremental window and we stop when a short page arrives.
      if (afterId) break;
      before = oldestIdThisPage;
      if (!before) break;
    }

    if (messageCount === 0) return ok(undefined);

    // A coarse time bucket so a channel re-read groups into one stable externalId per day of latest
    // activity (the connector emits one chat.thread per channel per read; the bucket keeps the
    // externalId stable across a same-day incremental re-read while distinguishing day-over-day rolls).
    const bucket = latest ? latest.toISOString().slice(0, 10) : "all";
    const thread: DiscordThread = {
      externalId: `${guildId}:${channelId}:${bucket}`,
      occurredAt: latest,
      rawText: parts.join("\n"),
      participantHandles: Array.from(handles),
      permalink: `https://discord.com/channels/${guildId}/${channelId}`,
      messageCount,
      lastMessageDirection: "INBOUND",
    };
    return ok({ thread, ...(highestId ? { highestId } : {}) });
  }

  // List the text channels of a guild (filtered to readable types).
  async function listGuildTextChannels(
    guildId: string,
  ): Promise<AppResult<{ id: string }[]>> {
    const res = await getJson(`/guilds/${guildId}/channels`);
    if (!res.ok) {
      if (res.error.code === "DISCORD_FORBIDDEN") return ok([]); // bot can't see this guild's channels
      return res;
    }
    const channels = asArray(res.data)
      .map(asRecord)
      .filter((c) => READABLE_CHANNEL_TYPES.has(asNumber(c.type) ?? -1))
      .map((c) => ({ id: asString(c.id) }))
      .filter((c) => c.id.length > 0);
    return ok(channels);
  }

  return {
    async healthCheck(): Promise<AppResult<string>> {
      // /users/@me confirms the bot token is valid; it does not require the Message Content intent.
      const res = await getJson("/users/@me");
      if (!res.ok) return res;
      const id = asString(asRecord(res.data).id) || "discord-bot";
      return ok(id);
    },

    async listThreads({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: DiscordThread[]; nextCursor?: string }>> {
      // Resolve the (guildId, channelId) set to read: the configured channel allowlist if present,
      // otherwise enumerate the bot's guilds -> text channels.
      const targets: { guildId: string; channelId: string }[] = [];

      if (channelAllow) {
        // For an explicit channel allowlist, resolve each channel's guild via GET /channels/{id} so the
        // permalink + externalId carry the real guild. A channel the bot cannot see is skipped.
        for (const channelId of channelAllow) {
          const res = await getJson(`/channels/${channelId}`);
          if (!res.ok) {
            if (res.error.code === "DISCORD_FORBIDDEN" || res.error.code === "DISCORD_PROVIDER_ERROR") {
              continue;
            }
            return res;
          }
          const guildId = asString(asRecord(res.data).guild_id) || "dm";
          targets.push({ guildId, channelId });
        }
      } else {
        const guildsRes = await getJson("/users/@me/guilds");
        if (!guildsRes.ok) return guildsRes;
        const guildIds = asArray(guildsRes.data)
          .map(asRecord)
          .map((g) => asString(g.id))
          .filter((id) => id.length > 0 && (!guildAllow || guildAllow.has(id)));

        for (const guildId of guildIds) {
          const channelsRes = await listGuildTextChannels(guildId);
          if (!channelsRes.ok) return channelsRes;
          for (const channel of channelsRes.data) {
            targets.push({ guildId, channelId: channel.id });
          }
        }
      }

      const items: DiscordThread[] = [];
      // The watermark is the per-channel max message id seen, encoded `channelId:messageId`. We return
      // the watermark for the LAST channel that produced messages (one WindowedRead drives one cursor);
      // per-channel watermarks are stable because lowerBoundMessageId scopes a `channelId:` cursor to
      // its own channel.
      let nextCursor: string | undefined;

      for (const { guildId, channelId } of targets) {
        const read = await readChannelThread(guildId, channelId, window);
        if (!read.ok) return read;
        const payload = read.data;
        if (!payload) continue;
        items.push(payload.thread);
        if (payload.highestId) nextCursor = `${channelId}:${payload.highestId}`;
      }

      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}

function isValidDate(value: string): boolean {
  return value.length > 0 && !Number.isNaN(new Date(value).getTime());
}
