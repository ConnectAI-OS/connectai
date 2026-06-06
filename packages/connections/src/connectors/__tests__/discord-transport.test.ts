import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDiscordTransport } from "../discord/transport.js";

const API = "https://discord.test/api/v10";
const BOT_TOKEN = "BOT.SECRET.TOKEN.do-not-leak";

// Discord snowflakes (creation time encoded in high bits). Increasing ids => increasing time.
const MSG_OLD = "1100000000000000000";
const MSG_MID = "1200000000000000000";
const MSG_NEW = "1300000000000000000";

const MESSAGE_OLD = "We should ship SSO for the enterprise tier.";
const MESSAGE_MID = "Agreed, I will own the rollout this sprint.";
const MESSAGE_NEW = "Customer escalated about the billing bug.";
const AUTHOR_A = "discord-user-1001";
const AUTHOR_B = "discord-user-1002";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

type Recorder = Array<{ url: string; auth: string | null }>;

function makeTransport(
  args: Parameters<typeof createDiscordTransport>[0] extends infer T ? Partial<T> : never,
  routes: (parsed: URL, init?: RequestInit) => Response | undefined,
  recorder?: Recorder,
) {
  const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const parsed = new URL(String(url));
    recorder?.push({
      url: parsed.toString(),
      auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null,
    });
    const res = routes(parsed, init);
    if (!res) throw new Error(`unexpected request ${parsed.toString()}`);
    return res;
  }) as unknown as typeof fetch;

  const transport = createDiscordTransport({
    botToken: BOT_TOKEN,
    ...args,
    fetcher,
  });
  return { transport, fetcher };
}

// Default guild-enumeration routes: one guild, one text channel, three messages newest-first.
function guildRoutes(parsed: URL): Response | undefined {
  const p = parsed.pathname;
  if (p.endsWith("/users/@me/guilds")) {
    return jsonResponse([{ id: "guild-1", name: "Acme" }]);
  }
  if (p.endsWith("/guilds/guild-1/channels")) {
    return jsonResponse([
      { id: "channel-2", type: 0, name: "general" },
      { id: "voice-9", type: 2, name: "Voice" }, // non-text: must be skipped
    ]);
  }
  if (p.endsWith("/channels/channel-2/messages")) {
    // newest-first (Discord order)
    return jsonResponse([
      { id: MSG_NEW, content: MESSAGE_NEW, author: { id: AUTHOR_B } },
      { id: MSG_MID, content: MESSAGE_MID, author: { id: AUTHOR_A } },
      { id: MSG_OLD, content: MESSAGE_OLD, author: { id: AUTHOR_A } },
    ]);
  }
  return undefined;
}

beforeEach(() => {
  process.env["DISCORD_API_URL"] = API;
});
afterEach(() => {
  delete process.env["DISCORD_API_URL"];
  vi.restoreAllMocks();
});

describe("createDiscordTransport.healthCheck", () => {
  it("returns the bot id on /users/@me 200 and sends a Bot auth header", async () => {
    const recorder: Recorder = [];
    const { transport } = makeTransport(
      {},
      (p) => (p.pathname.endsWith("/users/@me") ? jsonResponse({ id: "bot-123" }) : undefined),
      recorder,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data).toBe("bot-123");
    expect(recorder[0]!.auth).toBe(`Bot ${BOT_TOKEN}`);
  });

  it("maps 401 to DISCORD_UNAUTHORIZED", async () => {
    const { transport } = makeTransport({}, (p) =>
      p.pathname.endsWith("/users/@me") ? jsonResponse({ message: "401" }, 401) : undefined,
    );
    const res = await transport.healthCheck();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("DISCORD_UNAUTHORIZED");
  });
});

describe("createDiscordTransport.listThreads (guild enumeration)", () => {
  it("assembles rawText from channel messages and opaque author handles", async () => {
    const { transport } = makeTransport({}, guildRoutes);
    const res = await transport.listThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items).toHaveLength(1);
    const thread = res.data.items[0]!;

    expect(thread.externalId.startsWith("guild-1:channel-2:")).toBe(true);
    expect(thread.permalink).toBe("https://discord.com/channels/guild-1/channel-2");
    // rawText carries all three message bodies.
    expect(thread.rawText).toContain(MESSAGE_OLD);
    expect(thread.rawText).toContain(MESSAGE_MID);
    expect(thread.rawText).toContain(MESSAGE_NEW);
    // participantHandles are the opaque author user ids only.
    expect(new Set(thread.participantHandles)).toEqual(new Set([AUTHOR_A, AUTHOR_B]));
    expect(thread.messageCount).toBe(3);
    // nextCursor is the per-channel watermark `channelId:highestMessageId`.
    expect(res.data.nextCursor).toBe(`channel-2:${MSG_NEW}`);
  });

  it("skips non-text channels and never requests them", async () => {
    const recorder: Recorder = [];
    const { transport } = makeTransport({}, guildRoutes, recorder);
    await transport.listThreads({});
    expect(recorder.some((r) => r.url.includes("/channels/voice-9/"))).toBe(false);
  });
});

describe("createDiscordTransport.listThreads (window)", () => {
  it("honors a per-channel watermark sinceCursor via the ?after query param", async () => {
    const recorder: Recorder = [];
    const { transport } = makeTransport(
      {},
      (p) => {
        if (p.pathname.endsWith("/channels/channel-2/messages")) {
          // Only the newest message is "after" the watermark.
          return jsonResponse([{ id: MSG_NEW, content: MESSAGE_NEW, author: { id: AUTHOR_B } }]);
        }
        return guildRoutes(p);
      },
      recorder,
    );
    const res = await transport.listThreads({ window: { sinceCursor: `channel-2:${MSG_MID}` } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const msgReq = recorder.find((r) => r.url.includes("/channels/channel-2/messages"))!;
    expect(msgReq.url).toContain(`after=${MSG_MID}`);
    expect(res.data.items[0]!.rawText).toBe(MESSAGE_NEW);
    expect(res.data.items[0]!.rawText).not.toContain(MESSAGE_OLD);
  });

  it("caps total messages to window.limit", async () => {
    const { transport } = makeTransport({}, guildRoutes);
    const res = await transport.listThreads({ window: { limit: 2 } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items[0]!.messageCount).toBe(2);
  });
});

describe("createDiscordTransport.listThreads (configured channel allowlist)", () => {
  it("reads exactly the configured channels and resolves their guild, skipping enumeration", async () => {
    const recorder: Recorder = [];
    const { transport } = makeTransport(
      { channelIds: ["channel-2"] },
      (p) => {
        if (p.pathname.endsWith("/channels/channel-2") && !p.pathname.endsWith("/messages")) {
          return jsonResponse({ id: "channel-2", guild_id: "guild-1", type: 0 });
        }
        if (p.pathname.endsWith("/channels/channel-2/messages")) {
          return jsonResponse([{ id: MSG_NEW, content: MESSAGE_NEW, author: { id: AUTHOR_B } }]);
        }
        return undefined;
      },
      recorder,
    );
    const res = await transport.listThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.items).toHaveLength(1);
    expect(res.data.items[0]!.externalId.startsWith("guild-1:channel-2:")).toBe(true);
    // No guild enumeration happened.
    expect(recorder.some((r) => r.url.includes("/users/@me/guilds"))).toBe(false);
  });
});

describe("createDiscordTransport rate limiting", () => {
  it("retries on 429 honoring retry_after and then succeeds", async () => {
    let messageHits = 0;
    const { transport } = makeTransport({}, (p) => {
      if (p.pathname.endsWith("/channels/channel-2/messages")) {
        messageHits += 1;
        if (messageHits === 1) {
          // First hit is rate-limited; retry_after is tiny so the bounded backoff is fast.
          return jsonResponse({ retry_after: 0.01, message: "rate limited" }, 429, {
            "retry-after": "0.01",
          });
        }
        return jsonResponse([{ id: MSG_NEW, content: MESSAGE_NEW, author: { id: AUTHOR_B } }]);
      }
      return guildRoutes(p);
    });
    const res = await transport.listThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(messageHits).toBe(2); // one 429, one success
    expect(res.data.items[0]!.rawText).toBe(MESSAGE_NEW);
  });
});

describe("createDiscordTransport privacy", () => {
  it("never leaks the bot token into any returned field", async () => {
    const { transport } = makeTransport({}, guildRoutes);
    const res = await transport.listThreads({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const serialized = JSON.stringify(res.data);
    expect(serialized).not.toContain(BOT_TOKEN);
    expect(serialized).not.toContain("Bot ");
  });
});
