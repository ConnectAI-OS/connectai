import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeJiraCode,
} from "../src/oauth/token-exchange.js";
import { refreshAtlassianAccessToken } from "../src/oauth/refresh.js";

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
  jiraId: process.env["JIRA_CLIENT_ID"],
  jiraSecret: process.env["JIRA_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["SLACK_CLIENT_ID"] = "slack-id";
  process.env["SLACK_CLIENT_SECRET"] = "slack-secret";
  process.env["NOTION_CLIENT_ID"] = "notion-id";
  process.env["NOTION_CLIENT_SECRET"] = "notion-secret";
  process.env["JIRA_CLIENT_ID"] = "jira-id";
  process.env["JIRA_CLIENT_SECRET"] = "jira-secret";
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
  restore("JIRA_CLIENT_ID", prev.jiraId);
  restore("JIRA_CLIENT_SECRET", prev.jiraSecret);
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

describe("exchangeJiraCode", () => {
  it("returns refresh token, cloudId, siteUrl, and scopes after accessible-resources", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.includes("/oauth/token/accessible-resources")) {
        return jsonResponse([
          {
            id: "cloud-123",
            url: "https://acme.atlassian.net",
            name: "Acme Jira",
            scopes: ["read:issue-details:jira"],
          },
        ]);
      }
      return jsonResponse({
        access_token: "fixture-access",
        refresh_token: "fixture-refresh",
        expires_in: 3600,
        scope: "offline_access read:issue-details:jira",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeJiraCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("fixture-access");
      expect(r.data.refreshToken).toBe("fixture-refresh");
      expect(r.data.cloudId).toBe("cloud-123");
      expect(r.data.siteUrl).toBe("https://acme.atlassian.net");
      expect(r.data.scopes).toEqual(["offline_access", "read:issue-details:jira"]);
    }
    expect(calls.some((url) => url.includes("/oauth/token/accessible-resources"))).toBe(true);
  });

  it("errors when accessible-resources has no Jira site", async () => {
    const fetcher = (async (url: string) => {
      if (url.includes("/oauth/token/accessible-resources")) return jsonResponse([]);
      return jsonResponse({ access_token: "fixture-access", refresh_token: "fixture-refresh" });
    }) as unknown as typeof fetch;

    const r = await exchangeJiraCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("JIRA_CLOUD_ID_MISSING");
  });

  it("redacts raw Atlassian token error bodies", async () => {
    const sensitiveBody = {
      error: "invalid_grant",
      detail: "owner dana@acme.example token atlassian-token-should-not-leak",
    };
    const fetcher = (async () => jsonResponse(sensitiveBody, 400)) as unknown as typeof fetch;

    const r = await exchangeJiraCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Jira OAuth token exchange failed with HTTP 400.");
      expect(r.error.message).not.toContain("dana@acme.example");
      expect(r.error.message).not.toContain("atlassian-token-should-not-leak");
    }
  });

  it("redacts raw Atlassian accessible-resources error bodies", async () => {
    const fetcher = (async (url: string) => {
      if (url.includes("/oauth/token/accessible-resources")) {
        return jsonResponse(
          {
            error: "forbidden",
            detail: "site owner dana@acme.example token atlassian-token-should-not-leak",
          },
          403,
        );
      }
      return jsonResponse({ access_token: "fixture-access", refresh_token: "fixture-refresh" });
    }) as unknown as typeof fetch;

    const r = await exchangeJiraCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Jira accessible-resources request failed with HTTP 403.");
      expect(r.error.message).not.toContain("dana@acme.example");
      expect(r.error.message).not.toContain("atlassian-token-should-not-leak");
    }
  });
});

describe("refreshAtlassianAccessToken", () => {
  it("redacts raw Atlassian refresh error bodies", async () => {
    const fetcher = (async () =>
      jsonResponse(
        {
          error: "invalid_grant",
          detail: "owner dana@acme.example token atlassian-token-should-not-leak",
        },
        401,
      )) as unknown as typeof fetch;

    const r = await refreshAtlassianAccessToken({ refreshToken: "fixture-refresh", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Jira OAuth refresh failed with HTTP 401.");
      expect(r.error.message).not.toContain("dana@acme.example");
      expect(r.error.message).not.toContain("atlassian-token-should-not-leak");
    }
  });
});
