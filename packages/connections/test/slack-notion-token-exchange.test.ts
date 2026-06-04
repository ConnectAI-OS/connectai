import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeIntercomCode,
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
  intercomId: process.env["INTERCOM_CLIENT_ID"],
  intercomSecret: process.env["INTERCOM_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["SLACK_CLIENT_ID"] = "slack-id";
  process.env["SLACK_CLIENT_SECRET"] = "slack-secret";
  process.env["NOTION_CLIENT_ID"] = "notion-id";
  process.env["NOTION_CLIENT_SECRET"] = "notion-secret";
  process.env["INTERCOM_CLIENT_ID"] = "intercom-id";
  process.env["INTERCOM_CLIENT_SECRET"] = "intercom-secret";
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
  restore("INTERCOM_CLIENT_ID", prev.intercomId);
  restore("INTERCOM_CLIENT_SECRET", prev.intercomSecret);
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

describe("exchangeIntercomCode", () => {
  it("returns the bearer token and app id without returning admin PII", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/auth/eagle/token")) {
        return jsonResponse({
          token_type: "Bearer",
          token: "intercom-token",
          access_token: "intercom-token",
        });
      }
      return jsonResponse({
        type: "admin",
        id: "admin-1",
        name: "Dana Park",
        email: "dana@acme.example",
        app: { type: "app", id_code: "abc123", name: "Acme", region: "US" },
      });
    }) as unknown as typeof fetch;

    const r = await exchangeIntercomCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("intercom-token");
      expect(r.data.workspaceId).toBe("abc123");
      expect(r.data.region).toBe("US");
      expect(r.data.scopes).toEqual(["read_conversations"]);
      expect(JSON.stringify(r.data)).not.toContain("Dana Park");
      expect(JSON.stringify(r.data)).not.toContain("dana@acme.example");
      expect(JSON.stringify(r.data)).not.toContain("Acme");
    }
    expect(calls).toEqual([
      "https://api.intercom.io/auth/eagle/token",
      "https://api.intercom.io/me",
    ]);
  });

  it("errors when /me does not return an app id", async () => {
    const fetcher = (async (url: string) => {
      if (url.endsWith("/auth/eagle/token")) {
        return jsonResponse({ access_token: "intercom-token" });
      }
      return jsonResponse({ type: "admin", app: {} });
    }) as unknown as typeof fetch;

    const r = await exchangeIntercomCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("OAUTH_PROFILE_RESPONSE_MALFORMED");
  });

  it("redacts token endpoint error bodies", async () => {
    const fetcher = (async () =>
      jsonResponse(
        {
          error: "invalid_grant",
          email: "dana@acme.example",
          token: "intercom-secret-token",
        },
        400,
      )) as unknown as typeof fetch;

    const r = await exchangeIntercomCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Intercom token endpoint returned HTTP 400");
      expect(r.error.message).not.toContain("dana@acme.example");
      expect(r.error.message).not.toContain("intercom-secret-token");
    }
  });

  it("redacts profile endpoint error bodies", async () => {
    const fetcher = (async (url: string) => {
      if (url.endsWith("/auth/eagle/token")) {
        return jsonResponse({ access_token: "intercom-token" });
      }
      return jsonResponse(
        {
          error: "profile_failed",
          email: "admin@acme.example",
          token: "intercom-profile-token",
        },
        500,
      );
    }) as unknown as typeof fetch;

    const r = await exchangeIntercomCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Intercom /me returned HTTP 500");
      expect(r.error.message).not.toContain("admin@acme.example");
      expect(r.error.message).not.toContain("intercom-profile-token");
    }
  });
});
