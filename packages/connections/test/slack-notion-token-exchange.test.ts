import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeZoomCode,
} from "../src/oauth/token-exchange.js";
import { refreshZoomAccessToken } from "../src/oauth/refresh.js";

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
  zoomId: process.env["ZOOM_CLIENT_ID"],
  zoomSecret: process.env["ZOOM_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["SLACK_CLIENT_ID"] = "slack-id";
  process.env["SLACK_CLIENT_SECRET"] = "slack-secret";
  process.env["NOTION_CLIENT_ID"] = "notion-id";
  process.env["NOTION_CLIENT_SECRET"] = "notion-secret";
  process.env["ZOOM_CLIENT_ID"] = "zoom-id";
  process.env["ZOOM_CLIENT_SECRET"] = "zoom-secret";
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
  restore("ZOOM_CLIENT_ID", prev.zoomId);
  restore("ZOOM_CLIENT_SECRET", prev.zoomSecret);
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

describe("exchangeZoomCode", () => {
  it("returns refresh token, user id, account id, and scopes from Zoom OAuth plus /users/me", async () => {
    const requests: string[] = [];
    const fetcher = (async (url: string, init: { headers?: Record<string, string> }) => {
      requests.push(url);
      if (url === "https://zoom.us/oauth/token") {
        expect(init.headers?.["authorization"]).toBe(
          `Basic ${Buffer.from("zoom-id:zoom-secret").toString("base64")}`,
        );
        return jsonResponse({
          access_token: "zoom-access",
          refresh_token: "zoom-refresh",
          expires_in: 3600,
          scope:
            "user:read:user cloud_recording:read:list_user_recordings cloud_recording:read:meeting_transcript",
        });
      }
      if (url === "https://api.zoom.us/v2/users/me") {
        expect(init.headers?.["authorization"]).toBe("Bearer zoom-access");
        return jsonResponse({
          id: "zoom-user-1",
          account_id: "zoom-account-1",
          email: "owner@example.invalid",
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }) as unknown as typeof fetch;

    const r = await exchangeZoomCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.refreshToken).toBe("zoom-refresh");
      expect(r.data.userId).toBe("zoom-user-1");
      expect(r.data.accountId).toBe("zoom-account-1");
      expect("emailAddress" in r.data).toBe(false);
      expect(r.data.scopes).toContain("cloud_recording:read:meeting_transcript");
    }
    expect(requests).toEqual([
      "https://zoom.us/oauth/token",
      "https://api.zoom.us/v2/users/me",
    ]);
  });

  it("redacts Zoom token endpoint error bodies", async () => {
    const leakedEmail = "owner@example.invalid";
    const leakedToken = "zmu_secret_refresh_token_123";
    const fetcher = (async () =>
      new Response(JSON.stringify({ error: "invalid_grant", leakedEmail, leakedToken }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const r = await exchangeZoomCode({ code: "bad", redirectUri: "https://x/cb", fetcher });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Zoom token endpoint returned HTTP 400.");
      expect(r.error.message).not.toContain(leakedEmail);
      expect(r.error.message).not.toContain(leakedToken);
      expect(r.error.message).not.toContain("invalid_grant");
    }
  });

  it("redacts Zoom profile endpoint error bodies", async () => {
    const leakedEmail = "profile@example.invalid";
    const leakedToken = "zoom_access_token_secret_456";
    const fetcher = (async (url: string) => {
      if (url === "https://zoom.us/oauth/token") {
        return jsonResponse({
          access_token: "zoom-access",
          refresh_token: "zoom-refresh",
          expires_in: 3600,
        });
      }
      return new Response(JSON.stringify({ leakedEmail, leakedToken }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const r = await exchangeZoomCode({ code: "c", redirectUri: "https://x/cb", fetcher });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Zoom profile endpoint returned HTTP 403.");
      expect(r.error.message).not.toContain(leakedEmail);
      expect(r.error.message).not.toContain(leakedToken);
    }
  });
});

describe("refreshZoomAccessToken", () => {
  it("redacts Zoom refresh endpoint error bodies", async () => {
    const leakedEmail = "refresh@example.invalid";
    const leakedToken = "zoom_refresh_token_secret_789";
    const fetcher = (async () =>
      new Response(JSON.stringify({ leakedEmail, leakedToken }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const r = await refreshZoomAccessToken({ refreshToken: "refresh", fetcher });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toBe("Zoom token endpoint returned HTTP 401.");
      expect(r.error.message).not.toContain(leakedEmail);
      expect(r.error.message).not.toContain(leakedToken);
    }
  });
});
