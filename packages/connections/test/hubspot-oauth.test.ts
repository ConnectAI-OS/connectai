import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exchangeHubSpotCode } from "../src/oauth/token-exchange.js";
import { refreshHubSpotAccessToken } from "../src/oauth/refresh.js";
import { revokeHubSpotToken } from "../src/oauth/revoke.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const prev = {
  id: process.env["HUBSPOT_CLIENT_ID"],
  secret: process.env["HUBSPOT_CLIENT_SECRET"],
  tokenUrl: process.env["HUBSPOT_OAUTH_TOKEN_URL"],
  revokeUrl: process.env["HUBSPOT_OAUTH_REVOKE_URL"],
};

beforeEach(() => {
  process.env["HUBSPOT_CLIENT_ID"] = "hubspot-id";
  process.env["HUBSPOT_CLIENT_SECRET"] = "hubspot-secret";
  process.env["HUBSPOT_OAUTH_TOKEN_URL"] = "https://hubspot.test/oauth/2026-03/token";
  process.env["HUBSPOT_OAUTH_REVOKE_URL"] = "https://hubspot.test/oauth/2026-03/token/revoke";
});

afterEach(() => {
  const restore = (k: string, v: string | undefined): void => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  restore("HUBSPOT_CLIENT_ID", prev.id);
  restore("HUBSPOT_CLIENT_SECRET", prev.secret);
  restore("HUBSPOT_OAUTH_TOKEN_URL", prev.tokenUrl);
  restore("HUBSPOT_OAUTH_REVOKE_URL", prev.revokeUrl);
});

describe("exchangeHubSpotCode", () => {
  it("form-encodes the authorization code grant and returns portal-scoped tokens", async () => {
    let sentBody = "";
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://hubspot.test/oauth/2026-03/token");
      sentBody = String(init.body);
      return jsonResponse({
        access_token: "hs-access",
        refresh_token: "hs-refresh",
        hub_id: 123456,
        scopes: ["oauth", "crm.objects.deals.read"],
        expires_in: 1800,
      });
    }) as unknown as typeof fetch;

    const result = await exchangeHubSpotCode({
      code: "code-1",
      redirectUri: "https://api.test/oauth/hubspot/callback",
      fetcher,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(sentBody).toContain("grant_type=authorization_code");
    expect(sentBody).toContain("client_id=hubspot-id");
    expect(sentBody).toContain("client_secret=hubspot-secret");
    expect(sentBody).toContain("code=code-1");
    expect(result.data.refreshToken).toBe("hs-refresh");
    expect(result.data.accessToken).toBe("hs-access");
    expect(result.data.hubId).toBe("123456");
    expect(result.data.scopes).toContain("crm.objects.deals.read");
  });

  it("rejects token responses that omit granted scopes", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "hs-access",
        refresh_token: "hs-refresh",
        hub_id: 123456,
        expires_in: 1800,
      })) as unknown as typeof fetch;

    const result = await exchangeHubSpotCode({
      code: "code-1",
      redirectUri: "https://api.test/oauth/hubspot/callback",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OAUTH_SCOPE_INSUFFICIENT");
  });

  it("rejects token responses missing required CRM read scopes", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "hs-access",
        refresh_token: "hs-refresh",
        hub_id: 123456,
        scopes: ["oauth"],
        expires_in: 1800,
      })) as unknown as typeof fetch;

    const result = await exchangeHubSpotCode({
      code: "code-1",
      redirectUri: "https://api.test/oauth/hubspot/callback",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("OAUTH_SCOPE_INSUFFICIENT");
    expect(result.error.message).toContain("crm.objects.deals.read");
  });
});

describe("refreshHubSpotAccessToken", () => {
  it("form-encodes the refresh token grant and surfaces rotated refresh tokens", async () => {
    let sentBody = "";
    const fetcher = (async (_url: string, init: RequestInit) => {
      sentBody = String(init.body);
      return jsonResponse({
        access_token: "hs-access-2",
        refresh_token: "hs-refresh-2",
        hub_id: "123456",
        expires_in: 1800,
      });
    }) as unknown as typeof fetch;

    const result = await refreshHubSpotAccessToken({ refreshToken: "hs-refresh-1", fetcher });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(sentBody).toContain("grant_type=refresh_token");
    expect(sentBody).toContain("refresh_token=hs-refresh-1");
    expect(result.data.accessToken).toBe("hs-access-2");
    expect(result.data.refreshToken).toBe("hs-refresh-2");
    expect(result.data.hubId).toBe("123456");
  });

  it("maps invalid HubSpot refresh tokens to reconnect-required errors", async () => {
    const fetcher = (async () =>
      jsonResponse(
        {
          error: "invalid_grant",
          error_description: "refresh token revoked",
        },
        400,
      )) as unknown as typeof fetch;

    const result = await refreshHubSpotAccessToken({ refreshToken: "hs-refresh-1", fetcher });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("HUBSPOT_REFRESH_RECONNECT_REQUIRED");
    expect(result.error.statusHint).toBe(412);
    expect(result.error.message).toBe("HubSpot refresh token is no longer valid; reconnect the account.");
  });
});

describe("revokeHubSpotToken", () => {
  it("sends client credentials and refresh-token hint to the HubSpot revoke endpoint", async () => {
    let sentBody = "";
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(url).toBe("https://hubspot.test/oauth/2026-03/token/revoke");
      sentBody = String(init.body);
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;

    const result = await revokeHubSpotToken({ token: "hs-refresh", fetcher });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.acknowledged).toBe(true);
    expect(sentBody).toContain("client_id=hubspot-id");
    expect(sentBody).toContain("client_secret=hubspot-secret");
    expect(sentBody).toContain("token=hs-refresh");
    expect(sentBody).toContain("token_type_hint=refresh_token");
  });
});
