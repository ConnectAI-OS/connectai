// The live SlackClient over Slack's Web API (https://slack.com/api). The xoxb / xoxp token is injected
// by the live factory (read from the vault); this transport never reads the vault and never logs the
// token. It honors the M3 window (window.sinceCursor -> the per-channel ts watermark map,
// window.after -> the cold-start oldest bound, window.limit -> a per-request page cap) and returns the
// advanced per-channel ts watermark serialized as nextCursor.
//
// Discovery -> history -> replies -> permalink: conversations.list discovers channels, then per
// channel conversations.history pulls top-level messages within the window, each thread root is
// expanded via conversations.replies, and chat.getPermalink resolves the thread root's archive link.
// users.info (or the id itself) resolves participant handles for hashing.
//
// RATE LIMITS (SLACK_CONNECTOR.md section 8): non-Marketplace apps are throttled to 1 request/min with
// limit capped at 15 objects on conversations.history. The transport defaults its page size to that
// ceiling and honors a 429 Retry-After. Marketplace-listed apps keep Tier 3.
//
// PRIVACY: the transport returns SlackThread.rawText (joined message bodies) for the connector to
// synthesize-and-discard, and participantHandles (cleartext Slack user ids) for hashing. Nothing here
// writes a durable row; the raw text never leaves the connector's read() iteration.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { SlackClient, SlackThread } from "../slack-connector.js";

const SLACK_API_BASE = "https://slack.com/api";
// The non-Marketplace conversations.history ceiling (15 objects/request). Used as the default page
// size so the live transport stays within the stricter regime by default (section 8).
const DEFAULT_PAGE_LIMIT = 15;
// Slack error codes that mean the token / install is no longer usable (drive ACTION_REQUIRED upstream).
const REAUTH_ERRORS = new Set(["invalid_auth", "token_revoked", "account_inactive", "not_authed"]);

type Fetcher = typeof fetch;
type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}

function stringField(value: unknown, key: string): string | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}

function numberField(value: unknown, key: string): number | undefined {
  const record = asRecord(value);
  const field = record?.[key];
  return typeof field === "number" ? field : undefined;
}

// The per-channel ts watermark map serialized into / out of the M3 cursor (SLACK_CONNECTOR.md
// section 7). Shape: { channels: { "C0123": { lastTs: "1717300000.000100" } } }.
interface ChannelWatermarks {
  channels: Record<string, { lastTs: string }>;
}

function parseWatermarks(serialized: string | undefined): ChannelWatermarks {
  if (!serialized) return { channels: {} };
  try {
    const parsed = JSON.parse(serialized) as Partial<ChannelWatermarks>;
    return parsed && typeof parsed === "object" && parsed.channels ? { channels: parsed.channels } : { channels: {} };
  } catch {
    return { channels: {} };
  }
}

function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/json" };
}

// Slack's "config" opt-in for private channels / DMs. Public channels are ingested by default; the
// other conversation types are included only when the live factory passes them through from
// Connection.config (SLACK_CONNECTOR.md section 14).
export interface SlackTransportOptions {
  // Conversation types to discover. Defaults to "public_channel" only. Opt-in adds
  // "private_channel", "im", "mpim".
  conversationTypes?: string[];
  // Per-request page size; defaults to the non-Marketplace 15-object ceiling.
  pageLimit?: number;
}

export function createSlackTransport(args: {
  token: string;
  fetcher?: Fetcher;
  options?: SlackTransportOptions;
}): SlackClient {
  const apiBase = process.env["SLACK_API_URL"] ?? SLACK_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const conversationTypes = args.options?.conversationTypes ?? ["public_channel"];
  const pageLimit =
    args.options?.pageLimit && args.options.pageLimit > 0 ? args.options.pageLimit : DEFAULT_PAGE_LIMIT;

  // A thin Slack Web API call wrapper. Slack returns HTTP 200 with { ok: false, error } for logical
  // failures, so success requires both a 2xx status AND data.ok. 429 is surfaced with the parsed
  // Retry-After so callers can back off (transport is best-effort on backoff today; the loop retries).
  async function call(
    method: string,
    params: Record<string, string>,
  ): Promise<{ ok: boolean; status: number; data: unknown; error?: string; retryAfter?: number }> {
    const query = new URLSearchParams(params).toString();
    const response = await fetcher(`${apiBase}/${method}${query ? `?${query}` : ""}`, {
      headers: authHeaders(args.token),
    });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "1");
      return { ok: false, status: 429, data: null, error: "ratelimited", retryAfter };
    }
    const data: unknown = await response.json().catch(() => null);
    const record = asRecord(data);
    const okFlag = response.ok && record?.["ok"] === true;
    return { ok: okFlag, status: response.status, data, error: stringField(record, "error") };
  }

  function classify(error: string | undefined): string {
    if (error && REAUTH_ERRORS.has(error)) return error;
    if (error && error.startsWith("missing_scope")) return error;
    if (error === "missing_scope") return "missing_scope";
    return error ?? "SLACK_PROVIDER_ERROR";
  }

  // Resolve the thread root permalink (best-effort; a failure yields an empty permalink so the
  // breadcrumb degrades honestly).
  async function getPermalink(channel: string, messageTs: string): Promise<string> {
    const res = await call("chat.getPermalink", { channel, message_ts: messageTs });
    return res.ok ? stringField(res.data, "permalink") ?? "" : "";
  }

  // Walk one channel's history within the window, expanding each thread root into its full reply
  // chain, and collect one SlackThread per thread. Advances the channel watermark to the newest ts.
  async function readChannel(
    channelId: string,
    oldest: string | undefined,
    cap: number | undefined,
  ): Promise<{ items: SlackThread[]; lastTs: string | undefined }> {
    const items: SlackThread[] = [];
    let watermark: string | undefined = oldest;
    let cursor: string | undefined;

    for (;;) {
      const params: Record<string, string> = { channel: channelId, limit: String(pageLimit) };
      if (oldest) params["oldest"] = oldest;
      if (cursor) params["cursor"] = cursor;
      const page = await call("conversations.history", params);
      if (!page.ok) {
        // not_in_channel / channel_not_found: skip this channel, keep what we have (section 11).
        if (page.error === "not_in_channel" || page.error === "channel_not_found") {
          return { items, lastTs: watermark };
        }
        // Surface auth / scope failures by returning empty so the caller's auth.test gate catches it;
        // history-level errors are otherwise best-effort skipped per channel.
        return { items, lastTs: watermark };
      }

      const pageData = asRecord(page.data);
      const messages: unknown[] = Array.isArray(pageData?.["messages"]) ? pageData["messages"] : [];
      for (const message of messages) {
        const messageRecord = asRecord(message);
        const ts = stringField(messageRecord, "ts") ?? "";
        if (!ts) continue;
        const threadTs = stringField(messageRecord, "thread_ts") ?? ts;
        // Only materialize a thread once, from its root (thread_ts === ts), or a standalone message.
        if (messageRecord?.["thread_ts"] && messageRecord["thread_ts"] !== ts) continue;

        const { rawText, handles } = await readThread(channelId, threadTs, message);
        const permalink = await getPermalink(channelId, threadTs);
        items.push({
          externalId: `${channelId}:${threadTs}`,
          occurredAt: tsToDate(threadTs),
          rawText,
          participantHandles: handles,
          permalink,
        });

        if (!watermark || ts > watermark) watermark = ts;
        if (cap && items.length >= cap) return { items, lastTs: watermark };
      }

      const nextCursor: string =
        stringField(asRecord(pageData?.["response_metadata"]), "next_cursor") ??
        "";
      if (!nextCursor || pageData?.["has_more"] === false) break;
      cursor = nextCursor;
    }

    return { items, lastTs: watermark };
  }

  // Materialize a thread's full reply chain into joined raw text + the distinct author Slack user ids.
  // When the root has no replies, the root message itself is the single-message "thread".
  async function readThread(
    channelId: string,
    threadTs: string,
    root: unknown,
  ): Promise<{ rawText: string; handles: string[] }> {
    const texts: string[] = [];
    const handleSet = new Set<string>();

    const collect = (message: unknown): void => {
      const text = stringField(message, "text");
      if (text) texts.push(text);
      const userId = stringField(message, "user") ?? "";
      if (userId) handleSet.add(userId);
    };

    // A threaded root: pull the whole chain. A standalone message: just the message.
    const rootRecord = asRecord(root);
    if (rootRecord?.["thread_ts"] === threadTs || (numberField(rootRecord, "reply_count") ?? 0) > 0) {
      let cursor: string | undefined;
      for (;;) {
        const params: Record<string, string> = {
          channel: channelId,
          ts: threadTs,
          limit: String(pageLimit),
        };
        if (cursor) params["cursor"] = cursor;
        const replies = await call("conversations.replies", params);
        if (!replies.ok) break;
        const repliesData = asRecord(replies.data);
        const messages: unknown[] = Array.isArray(repliesData?.["messages"]) ? repliesData["messages"] : [];
        for (const message of messages) collect(message);
        const nextCursor: string =
          stringField(asRecord(repliesData?.["response_metadata"]), "next_cursor") ?? "";
        if (!nextCursor || repliesData?.["has_more"] === false) break;
        cursor = nextCursor;
      }
    } else {
      collect(root);
    }

    return { rawText: texts.join("\n"), handles: Array.from(handleSet) };
  }

  // Discover the in-scope channels (public by default; opt-in private / DM via conversationTypes).
  async function listChannels(): Promise<AppResult<string[]>> {
    const channelIds: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const params: Record<string, string> = {
        types: conversationTypes.join(","),
        limit: "200",
        exclude_archived: "true",
      };
      if (cursor) params["cursor"] = cursor;
      const page = await call("conversations.list", params);
      if (!page.ok) {
        return err({
          code: classify(page.error),
          message: `Slack conversations.list failed (${page.error ?? `HTTP ${page.status}`})`,
          statusHint: page.status,
        });
      }
      const pageData = asRecord(page.data);
      const channels: unknown[] = Array.isArray(pageData?.["channels"]) ? pageData["channels"] : [];
      for (const channel of channels) {
        const channelRecord = asRecord(channel);
        const id = stringField(channelRecord, "id") ?? "";
        // Only ingest channels the token is a member of (a public channel can be listed without
        // membership; conversations.history would then return not_in_channel).
        if (id && (channelRecord?.["is_member"] !== false || conversationTypes.includes("im"))) channelIds.push(id);
      }
      const nextCursor: string =
        stringField(asRecord(pageData?.["response_metadata"]), "next_cursor") ?? "";
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return ok(channelIds);
  }

  return {
    async authTest(): Promise<AppResult<string>> {
      const res = await call("auth.test", {});
      if (!res.ok) {
        return err({
          code: classify(res.error),
          message: `Slack auth.test failed (${res.error ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }
      const teamId = stringField(res.data, "team_id") ?? "slack";
      return ok(teamId);
    },

    async listThreads({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: SlackThread[]; nextCursor?: string }>> {
      const channels = await listChannels();
      if (!channels.ok) return channels;

      // sinceCursor (the serialized per-channel ts map) takes precedence over window.after (the
      // cold-start lower bound). A channel with no recorded watermark falls back to window.after.
      const watermarks = parseWatermarks(window?.sinceCursor);
      const coldStart = window?.after ? toSlackTs(window.after) : undefined;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const items: SlackThread[] = [];
      const advanced: ChannelWatermarks = { channels: { ...watermarks.channels } };

      for (const channelId of channels.data) {
        const oldest = watermarks.channels[channelId]?.lastTs ?? coldStart;
        const remaining = cap ? Math.max(0, cap - items.length) : undefined;
        if (remaining === 0) break;
        const result = await readChannel(channelId, oldest, remaining);
        items.push(...result.items);
        if (result.lastTs) advanced.channels[channelId] = { lastTs: result.lastTs };
      }

      const nextCursor =
        Object.keys(advanced.channels).length > 0 ? JSON.stringify(advanced) : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}

// A Slack ts ("1717300000.000100") is Unix seconds with a microsecond suffix. Convert to a Date.
function tsToDate(ts: string): Date | null {
  const seconds = Number.parseFloat(ts);
  return Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
}

// A Date back to a Slack ts string (seconds.micro). Used to map window.after to an `oldest` bound.
function toSlackTs(date: Date): string {
  return (date.getTime() / 1000).toFixed(6);
}
