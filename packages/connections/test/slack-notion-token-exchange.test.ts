import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeLinearCode,
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeCalendlyCode,
  exchangeIntercomCode,
  exchangeJiraCode,
  exchangeZoomCode,
  exchangeStripeCode,
  exchangeAttioCode,
  exchangeMicrosoft365Code,
} from "../src/oauth/token-exchange.js";
import { refreshAtlassianAccessToken, refreshZoomAccessToken } from "../src/oauth/refresh.js";
import { getOAuthConfig } from "../src/oauth/platforms.js";

// The exchange functions take an injectable fetcher, so the SAME code that runs in prod is exercised
// here with a fake fetcher (no network, no env-conditional branch).

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeIdToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${header}.${payload}.sig`;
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
  intercomId: process.env["INTERCOM_CLIENT_ID"],
  intercomSecret: process.env["INTERCOM_CLIENT_SECRET"],
  jiraId: process.env["JIRA_CLIENT_ID"],
  jiraSecret: process.env["JIRA_CLIENT_SECRET"],
  zoomId: process.env["ZOOM_CLIENT_ID"],
  zoomSecret: process.env["ZOOM_CLIENT_SECRET"],
  stripeId: process.env["STRIPE_CLIENT_ID"],
  stripeSecret: process.env["STRIPE_CLIENT_SECRET"],
  attioId: process.env["ATTIO_CLIENT_ID"],
  attioSecret: process.env["ATTIO_CLIENT_SECRET"],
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
  process.env["CALENDLY_CLIENT_ID"] = "calendly-id";
  process.env["CALENDLY_CLIENT_SECRET"] = "calendly-secret";
  process.env["LINEAR_CLIENT_ID"] = "linear-id";
  process.env["LINEAR_CLIENT_SECRET"] = "linear-secret";
  process.env["INTERCOM_CLIENT_ID"] = "intercom-id";
  process.env["INTERCOM_CLIENT_SECRET"] = "intercom-secret";
  process.env["JIRA_CLIENT_ID"] = "jira-id";
  process.env["JIRA_CLIENT_SECRET"] = "jira-secret";
  process.env["ZOOM_CLIENT_ID"] = "zoom-id";
  process.env["ZOOM_CLIENT_SECRET"] = "zoom-secret";
  process.env["STRIPE_CLIENT_ID"] = "stripe-id";
  process.env["STRIPE_CLIENT_SECRET"] = "stripe-secret";
  process.env["ATTIO_CLIENT_ID"] = "attio-id";
  process.env["ATTIO_CLIENT_SECRET"] = "attio-secret";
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
  restore("CALENDLY_CLIENT_ID", prev.calendlyId);
  restore("CALENDLY_CLIENT_SECRET", prev.calendlySecret);
  restore("LINEAR_CLIENT_ID", prev.linearId);
  restore("LINEAR_CLIENT_SECRET", prev.linearSecret);
  restore("INTERCOM_CLIENT_ID", prev.intercomId);
  restore("INTERCOM_CLIENT_SECRET", prev.intercomSecret);
  restore("JIRA_CLIENT_ID", prev.jiraId);
  restore("JIRA_CLIENT_SECRET", prev.jiraSecret);
  restore("ZOOM_CLIENT_ID", prev.zoomId);
  restore("ZOOM_CLIENT_SECRET", prev.zoomSecret);
  restore("STRIPE_CLIENT_ID", prev.stripeId);
  restore("STRIPE_CLIENT_SECRET", prev.stripeSecret);
  restore("ATTIO_CLIENT_ID", prev.attioId);
  restore("ATTIO_CLIENT_SECRET", prev.attioSecret);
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

describe("exchangeJiraCode", () => {
  it("requests the granular scopes required by the Jira /myself health probe", () => {
    expect(getOAuthConfig("jira")?.scopes).toEqual(
      expect.arrayContaining([
        "read:application-role:jira",
        "read:group:jira",
        "read:user:jira",
        "read:avatar:jira",
      ]),
    );
  });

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


describe('exchangeStripeCode', () => {
  it('returns access and refresh tokens, account id, mode, and scopes', async () => {
    const sentBodies: URLSearchParams[] = [];
    const fetcher = (async (_url: string, init: { body?: URLSearchParams }) => {
      if (init.body) sentBodies.push(init.body);
      return jsonResponse({
        access_token: 'stripe-oauth-access-unit',
        refresh_token: 'rt_stripe_refresh',
        stripe_user_id: 'acct_123',
        livemode: true,
        scope: 'stripe_apps',
        token_type: 'bearer',
      });
    }) as unknown as typeof fetch;

    const r = await exchangeStripeCode({ code: 'c', redirectUri: 'https://x/cb', fetcher });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe('stripe-oauth-access-unit');
      expect(r.data.refreshToken).toBe('rt_stripe_refresh');
      expect(r.data.stripeAccountId).toBe('acct_123');
      expect(r.data.livemode).toBe(true);
      expect(r.data.scopes).toEqual(['stripe_apps']);
    }
    const sentBody = sentBodies[0];
    expect(sentBody?.get('grant_type')).toBe('authorization_code');
    expect(sentBody?.get('client_id')).toBe('stripe-id');
    expect(sentBody?.get('client_secret')).toBe('stripe-secret');
  });

  it('errors on a non-200 from the Stripe OAuth token endpoint', async () => {
    const fetcher = (async () =>
      jsonResponse({ error: 'invalid_grant' }, 400)) as unknown as typeof fetch;
    const r = await exchangeStripeCode({ code: 'bad', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('OAUTH_TOKEN_EXCHANGE_FAILED');
  });
});


describe("exchangeAttioCode", () => {
  it("returns the access token, workspace id, and introspected scopes", async () => {
    const seenUrls: string[] = [];
    const fetcher = (async (url: string) => {
      seenUrls.push(url);
      if (url.endsWith("/oauth/token")) {
        return jsonResponse({ access_token: "attio-token", token_type: "Bearer" });
      }
      return jsonResponse({
        active: true,
        workspace_id: "ws-attio",
        scope: "object_configuration:read record_permission:read list_entry:read list_configuration:read",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeAttioCode({ code: "c", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("attio-token");
      expect(r.data.workspaceId).toBe("ws-attio");
      expect(r.data.scopes).toContain("record_permission:read");
    }
    expect(seenUrls).toEqual([
      "https://app.attio.com/oauth/token",
      "https://app.attio.com/oauth/introspect",
    ]);
  });

  it("errors when Attio introspection returns inactive", async () => {
    const fetcher = (async (url: string) => {
      if (url.endsWith("/oauth/token")) {
        return jsonResponse({ access_token: "attio-token", token_type: "Bearer" });
      }
      return jsonResponse({ active: false });
    }) as unknown as typeof fetch;

    const r = await exchangeAttioCode({ code: "bad", redirectUri: "https://x/cb", fetcher });
    expect(r.ok).toBe(false);
  });
});


// Discord no longer has an OAuth token exchange: it pivoted to a bot-token API connector (Discord user
// OAuth cannot read channel message history over REST). Its transport is covered by
// discord-transport.test.ts; the prior exchangeDiscordCode test was removed with the helper.

describe("exchangeMicrosoft365Code", () => {
  it("requests OIDC identity scopes because the callback resolves identity from id_token", () => {
    const config = getOAuthConfig("microsoft-365");

    expect(config?.scopes).toEqual(
      expect.arrayContaining(["openid", "profile", "email", "offline_access", "Mail.Read"]),
    );
  });

  it("uses the Microsoft id_token for identity when Graph /me rejects the fresh access token", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/oauth2/v2.0/token")) {
        return jsonResponse({
          access_token: "microsoft-access",
          refresh_token: "microsoft-refresh",
          expires_in: 3600,
          scope: "openid profile email offline_access Mail.Read",
          token_type: "Bearer",
          id_token: makeIdToken({
            aud: "microsoft-id",
            oid: "graph-user-from-token",
            sub: "subject-fallback",
            name: "Founder",
            preferred_username: "founder@example.com",
          }),
        });
      }
      return jsonResponse({ error: { code: "UnknownError", message: "" } }, 401);
    }) as unknown as typeof fetch;

    const r = await exchangeMicrosoft365Code({ code: "c", redirectUri: "https://x/cb", fetcher });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.refreshToken).toBe("microsoft-refresh");
      expect(r.data.userId).toBe("graph-user-from-token");
      expect(r.data.displayName).toBe("Founder");
    }
    expect(calls).toEqual(["https://login.microsoftonline.com/common/oauth2/v2.0/token"]);
  });

  it("returns a refresh token, scopes, and a Graph user identity", async () => {
    const calls: string[] = [];
    const requestedScopes: string[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith("/oauth2/v2.0/token")) {
        const params = new URLSearchParams(String(init?.body));
        requestedScopes.push(...(params.get("scope") ?? "").split(/\s+/).filter(Boolean));
        return jsonResponse({
          access_token: "microsoft-access",
          refresh_token: "microsoft-refresh",
          expires_in: 3600,
          scope: "offline_access User.Read Mail.Read Calendars.Read Files.Read.All Sites.Read.All Chat.Read ChannelMessage.Read.All",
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
        "User.Read",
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
    expect(requestedScopes).toEqual(
      expect.arrayContaining(["offline_access", "User.Read", "Mail.Read"]),
    );
  });
});
