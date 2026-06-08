import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exchangeQuickBooksOnlineCode,
  refreshQuickBooksOnlineAccessToken,
} from "../src/oauth/token-exchange.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const prev = {
  clientId: process.env["INTUIT_CLIENT_ID"],
  clientSecret: process.env["INTUIT_CLIENT_SECRET"],
};

beforeEach(() => {
  process.env["INTUIT_CLIENT_ID"] = "intuit-id";
  process.env["INTUIT_CLIENT_SECRET"] = "intuit-secret";
});

afterEach(() => {
  const restore = (key: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore("INTUIT_CLIENT_ID", prev.clientId);
  restore("INTUIT_CLIENT_SECRET", prev.clientSecret);
});

describe("exchangeQuickBooksOnlineCode", () => {
  it("returns realm-scoped refresh metadata from the Intuit token response", async () => {
    let sentAuth: string | null = null;
    const fetcher = (async (_url: string, init: { headers?: Record<string, string> }) => {
      sentAuth = init.headers?.["authorization"] ?? null;
      return jsonResponse({
        access_token: "qbo-access",
        refresh_token: "qbo-refresh",
        expires_in: 3600,
        x_refresh_token_expires_in: 155520000,
        scope: "com.intuit.quickbooks.accounting",
        token_type: "bearer",
      });
    }) as unknown as typeof fetch;

    const r = await exchangeQuickBooksOnlineCode({
      code: "c",
      redirectUri: "https://x/oauth/quickbooks-online/callback",
      realmId: "4620816365264855310",
      fetcher,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("qbo-access");
      expect(r.data.refreshToken).toBe("qbo-refresh");
      expect(r.data.realmId).toBe("4620816365264855310");
      expect(r.data.scopes).toEqual(["com.intuit.quickbooks.accounting"]);
      expect(r.data.xRefreshTokenExpiresAt).toBeTruthy();
    }
    expect(sentAuth).toBe(`Basic ${Buffer.from("intuit-id:intuit-secret").toString("base64")}`);
  });

  it("errors when Intuit does not send a realmId through the callback", async () => {
    const fetcher = (async () => jsonResponse({ access_token: "a", refresh_token: "r" })) as unknown as typeof fetch;
    const r = await exchangeQuickBooksOnlineCode({
      code: "c",
      redirectUri: "https://x/oauth/quickbooks-online/callback",
      fetcher,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("QUICKBOOKS_REALM_ID_MISSING");
  });
});

describe("refreshQuickBooksOnlineAccessToken", () => {
  it("returns a rotated refresh token when Intuit includes one", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "new-access",
        refresh_token: "new-refresh",
        expires_in: 3600,
        x_refresh_token_expires_in: 155520000,
      })) as unknown as typeof fetch;

    const r = await refreshQuickBooksOnlineAccessToken({
      refreshToken: "old-refresh",
      fetcher,
    });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe("new-access");
      expect(r.data.refreshToken).toBe("new-refresh");
      expect(r.data.xRefreshTokenExpiresAt).toBeTruthy();
    }
  });
});
