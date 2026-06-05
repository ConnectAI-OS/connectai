import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeDiscordCode,
  exchangeMicrosoft365Code,
} from "../src/oauth/token-exchange.js";

// The exchange functions take an injectable fetcher, so the SAME code that runs in prod is exercised
// here with a fake fetcher (no network, no env-conditional branch).

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const prev = {
  slackId: process.env["SLACK_CLIENT_ID"],
  slackSecret: process.env["SLACK_CLIENT_SECRET"],
  notionId: process.env["NOTION_CLIENT_ID"],
  notionSecret: process.env["NOTION_CLIENT_SECRET"],
  discordId: process.env["DISCORD_CLIENT_ID"],
  discordSecret: process.env["DISCORD_CLIENT_SECRET"],
  microsoftId: process.env["MICROSOFT_CLIENT_ID"],
  microsoftSecret: process.env["MICROSOFT_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["SLACK_CLIENT_ID"] = "slack-id";
  process.env["SLACK_CLIENT_SECRET"] = "slack-secret";
  process.env["NOTION_CLIENT_ID"] = "notion-id";
  process.env["NOTION_CLIENT_SECRET"] = "notion-secret";
  process.env["DISCORD_CLIENT_ID"] = "discord-id";
  process.env["DISCORD_CLIENT_SECRET"] = "discord-secret";
  process.env["MICROSOFT_CLIENT_ID"] = "microsoft-id";
  process.env["MICROSOFT_CLIENT_SECRET"] = "microsoft-secret";
});

afterEach(() => {
  const restore = (k: string, v: string | undefined): void => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  restore("SLACK_CLIENT_ID", prev.slackId);
  restore("SLACK_CLIENT_SECRET", prev.slackSecret);
  restore("NOTION_CLIENT_ID", prev.notionId);
  restore("NOTION_CLIENT_SECRET", prev.notionSecret);
  restore("DISCORD_CLIENT_ID", prev.discordId);
  restore("DISCORD_CLIENT_SECRET", prev.discordSecret);
  restore("MICROSOFT_CLIENT_ID", prev.microsoftId);
  restore("MICROSOFT_CLIENT_SECRET", prev.microsoftSecret);
});

describe("exchangeSlackCode", () => {
  it("returns the bot token, team, and scopes from oauth.v2.access", async () => {
    const fetcher = (async () =>
      jsonResponse({
        ok: true,
        access_token: "xoxb-123",
        token_type: "bot",
        scope: "channels:history,channels:read,users:read",
        bot_user_id: "U0BOT",
        team: { id: "T123", name: "Acme" },
        authed_user: { id: "U0USER", access_token: "xoxp-789" },
      })) as unknown as typeof fetch;

    const r = await exchangeSlackCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.botToken).toBe("xoxb-123");
      expect(r.data.userToken).toBe("xoxp-789");
      expect(r.data.teamId).toBe("T123");
      expect(r.data.teamName).toBe("Acme");
      expect(r.data.scopes).toEqual(["channels:history", "channels:read", "users:read"]);
    }
  });

  it("errors when Slack returns ok:false (HTTP 200 with an error)", async () => {
    const fetcher = (async () =>
      jsonResponse({ ok: false, error: "invalid_code" })) as unknown as typeof fetch;
    const r = await exchangeSlackCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
  });
});

describe("exchangeNotionCode", () => {
  it("returns the access token, workspace, and botId, sending Basic auth", async () => {
    let sentAuth: string | null = null;
    const fetcher = (async (_url: string, init: { headers?: Record<string, string> }) => {
      sentAuth = init.headers?.["authorization"] ?? null;
      return jsonResponse({
        access_token: "ntn-secret",
        bot_id: "bot-1",
        workspace_id: "ws-1",
        workspace_name: "Acme WS",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeNotionCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("ntn-secret");
      expect(r.data.botId).toBe("bot-1");
      expect(r.data.workspaceId).toBe("ws-1");
      expect(r.data.workspaceName).toBe("Acme WS");
    }
    expect(sentAuth).toBe(`Basic ${Buffer.from("notion-id:notion-secret").toString("base64")}`);
  });

  it("errors on a non-200 from the Notion token endpoint", async () => {
    const fetcher = (async () =>
      jsonResponse({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    const r = await exchangeNotionCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
  });
});

describe("exchangeDiscordCode", () => {
  it("returns user OAuth tokens and a Discord user identity without a bot token", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/oauth2/token")) {
        return jsonResponse({
          access_token: "discord-access",
          refresh_token: "discord-refresh",
          expires_in: 3600,
          scope: "messages.read identify guilds",
          token_type: "Bearer",
        });
      }
      return jsonResponse({
        id: "discord-user-1",
        username: "founder",
        global_name: "Founder",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeDiscordCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("discord-access");
      expect(r.data.refreshToken).toBe("discord-refresh");
      expect(r.data.userId).toBe("discord-user-1");
      expect(r.data.displayName).toBe("Founder");
      expect(r.data.scopes).toEqual(["messages.read", "identify", "guilds"]);
    }
    expect(calls).toEqual([
      "https://discord.com/api/oauth2/token",
      "https://discord.com/api/users/@me",
    ]);
  });
});

describe("exchangeMicrosoft365Code", () => {
  it("returns a refresh token, scopes, and a Graph user identity", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/oauth2/v2.0/token")) {
        return jsonResponse({
          access_token: "microsoft-access",
          refresh_token: "microsoft-refresh",
          expires_in: 3600,
          scope: "offline_access Mail.Read Calendars.Read Files.Read.All Sites.Read.All Chat.Read ChannelMessage.Read.All",
          token_type: "Bearer",
        });
      }
      return jsonResponse({
        id: "graph-user-1",
        displayName: "Founder",
        userPrincipalName: "founder@example.com",
        mail: "founder@example.com",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeMicrosoft365Code({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.refreshToken).toBe("microsoft-refresh");
      expect(r.data.userId).toBe("graph-user-1");
      expect(r.data.displayName).toBe("Founder");
      expect(r.data.scopes).toEqual([
        "offline_access",
        "Mail.Read",
        "Calendars.Read",
        "Files.Read.All",
        "Sites.Read.All",
        "Chat.Read",
        "ChannelMessage.Read.All",
      ]);
    }
    expect(calls).toEqual([
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      "https://graph.microsoft.com/v1.0/me",
    ]);
  });
});
