import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeLinearCode,
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeCalendlyCode,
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
  calendlyId: process.env["CALENDLY_CLIENT_ID"],
  calendlySecret: process.env["CALENDLY_CLIENT_SECRET"],
  linearId: process.env["LINEAR_CLIENT_ID"],
  linearSecret: process.env["LINEAR_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["SLACK_CLIENT_ID"] = "slack-id";
  process.env["SLACK_CLIENT_SECRET"] = "slack-secret";
  process.env["NOTION_CLIENT_ID"] = "notion-id";
  process.env["NOTION_CLIENT_SECRET"] = "notion-secret";
  process.env["CALENDLY_CLIENT_ID"] = "calendly-id";
  process.env["CALENDLY_CLIENT_SECRET"] = "calendly-secret";
  process.env["LINEAR_CLIENT_ID"] = "linear-id";
  process.env["LINEAR_CLIENT_SECRET"] = "linear-secret";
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
  restore("CALENDLY_CLIENT_ID", prev.calendlyId);
  restore("CALENDLY_CLIENT_SECRET", prev.calendlySecret);
  restore("LINEAR_CLIENT_ID", prev.linearId);
  restore("LINEAR_CLIENT_SECRET", prev.linearSecret);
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

describe("exchangeCalendlyCode", () => {
  it("returns the OAuth token, current user URI, organization URI, and scopes", async () => {
    const calls: Array<{ url: URL; auth: string | null; body: string }> = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      const parsed = new URL(url);
      const headers = init.headers as Record<string, string> | undefined;
      calls.push({
        url: parsed,
        auth: headers?.authorization ?? null,
        body: init.body instanceof URLSearchParams ? init.body.toString() : String(init.body ?? ""),
      });
      if (parsed.pathname === "/oauth/token") {
        return jsonResponse({
          access_token: "cal-access",
          refresh_token: "cal-refresh",
          expires_in: 7200,
          scope: "scheduled_events:read users:read",
          token_type: "Bearer",
          owner: "https://api.calendly.com/users/user-from-token",
          organization: "https://api.calendly.com/organizations/org-from-token",
        });
      }
      if (parsed.pathname === "/users/me") {
        expect(headers?.authorization).toBe("Bearer cal-access");
        return jsonResponse({
          resource: {
            uri: "https://api.calendly.com/users/user-1",
            name: "Redacted User",
            current_organization: "https://api.calendly.com/organizations/org-1",
          },
        });
      }
      throw new Error(`unexpected request ${parsed.toString()}`);
    }) as unknown as typeof fetch;

    const result = await exchangeCalendlyCode({
      code: "code-1",
      redirectUri: "https://api.example.com/oauth/calendly/callback",
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      accessToken: "cal-access",
      refreshToken: "cal-refresh",
      userUri: "https://api.calendly.com/users/user-1",
      userName: "Redacted User",
      organizationUri: "https://api.calendly.com/organizations/org-1",
      scopes: ["scheduled_events:read", "users:read"],
    });
    expect(result.data.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(calls[0]!.body).toContain("client_id=calendly-id");
    expect(calls[0]!.body).toContain("client_secret=calendly-secret");
    expect(calls.map((call) => call.url.pathname)).toEqual(["/oauth/token", "/users/me"]);
  });

  it("errors on a non-200 from the Calendly token endpoint", async () => {
    const fetcher = (async () =>
      jsonResponse({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    const result = await exchangeCalendlyCode({
      code: "bad",
      redirectUri: "https://api.example.com/oauth/calendly/callback",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
  });
});

describe("exchangeLinearCode", () => {
  it("returns OAuth tokens, scopes, expiry, and resolves the Linear organization id", async () => {
    const seenBodies: string[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      seenBodies.push(String(init.body));
      if (seenBodies.length === 1) {
        return jsonResponse({
          access_token: "lin-access",
          refresh_token: "lin-refresh",
          token_type: "Bearer",
          expires_in: 86_399,
          scope: "read",
        });
      }
      return jsonResponse({
        data: {
          viewer: {
            id: "usr_linear",
            organization: { id: "org_linear", urlKey: "acme" },
          },
        },
      });
    }) as unknown as typeof fetch;

    const r = await exchangeLinearCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    expect(seenBodies[0]).toContain("grant_type=authorization_code");
    expect(seenBodies[0]).toContain("client_id=linear-id");
    expect(seenBodies[0]).toContain("client_secret=linear-secret");
    if (r.ok) {
      expect(r.data.accessToken).toBe("lin-access");
      expect(r.data.refreshToken).toBe("lin-refresh");
      expect(r.data.organizationId).toBe("org_linear");
      expect(r.data.organizationUrlKey).toBe("acme");
      expect(r.data.scopes).toEqual(["read"]);
      expect(new Date(r.data.expiresAt).getTime()).toBeGreaterThan(Date.now());
    }
  });

  it("errors on a malformed Linear token response", async () => {
    const fetcher = (async () => jsonResponse({ access_token: "missing-refresh" })) as unknown as typeof fetch;
    const r = await exchangeLinearCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("OAUTH_TOKEN_RESPONSE_MALFORMED");
  });
});
