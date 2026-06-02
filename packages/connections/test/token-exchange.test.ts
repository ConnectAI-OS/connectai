import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { exchangeGoogleCode } from "../src/oauth/token-exchange.js";

// Build a synthetic id_token: header.payload.signature where payload is base64url JSON. The
// exchange path trusts the payload (it came from Google over HTTPS authed with our client_secret),
// so no real signature is required.
function makeIdToken(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${header}.${payload}.sig`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const prevClientId = process.env["GOOGLE_OAUTH_CLIENT_ID"];
const prevClientSecret = process.env["GOOGLE_OAUTH_CLIENT_SECRET"];

beforeEach(() => {
  process.env["GOOGLE_OAUTH_CLIENT_ID"] = "client-id";
  process.env["GOOGLE_OAUTH_CLIENT_SECRET"] = "client-secret";
});

afterEach(() => {
  if (prevClientId === undefined) delete process.env["GOOGLE_OAUTH_CLIENT_ID"];
  else process.env["GOOGLE_OAUTH_CLIENT_ID"] = prevClientId;
  if (prevClientSecret === undefined) delete process.env["GOOGLE_OAUTH_CLIENT_SECRET"];
  else process.env["GOOGLE_OAUTH_CLIENT_SECRET"] = prevClientSecret;
});

describe("exchangeGoogleCode", () => {
  it("happy path returns refreshToken + emailAddress + scopes from the id_token", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        refresh_token: "refresh-456",
        expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/gmail.modify",
        token_type: "Bearer",
        id_token: makeIdToken({
          email: "owner@example.com",
          email_verified: true,
          aud: "client-id",
        }),
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.refreshToken).toBe("refresh-456");
      expect(result.data.accessToken).toBe("access-123");
      expect(result.data.emailAddress).toBe("owner@example.com");
      expect(result.data.scopes).toContain("openid");
      expect(result.data.scopes).toContain(
        "https://www.googleapis.com/auth/gmail.modify",
      );
    }
  });

  it("fails OAUTH_REFRESH_TOKEN_MISSING when Google omits refresh_token", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        expires_in: 3600,
        id_token: makeIdToken({
          email: "owner@example.com",
          email_verified: true,
          aud: "client-id",
        }),
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("OAUTH_REFRESH_TOKEN_MISSING");
  });

  it("fails GMAIL_ID_TOKEN_MISSING when there is no id_token", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        refresh_token: "refresh-456",
        expires_in: 3600,
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("GMAIL_ID_TOKEN_MISSING");
  });

  it("fails GMAIL_ID_TOKEN_MALFORMED when the id_token has no email claim", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        refresh_token: "refresh-456",
        expires_in: 3600,
        id_token: makeIdToken({ sub: "123" }),
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("GMAIL_ID_TOKEN_MALFORMED");
  });

  it("fails GMAIL_ID_TOKEN_MALFORMED when email_verified is not true (sc-2)", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        refresh_token: "refresh-456",
        expires_in: 3600,
        id_token: makeIdToken({
          email: "owner@example.com",
          email_verified: false,
          aud: "client-id",
        }),
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("GMAIL_ID_TOKEN_MALFORMED");
  });

  it("fails GMAIL_ID_TOKEN_MALFORMED when aud does not match the client_id (sc-2)", async () => {
    const fetcher = (async () =>
      jsonResponse({
        access_token: "access-123",
        refresh_token: "refresh-456",
        expires_in: 3600,
        id_token: makeIdToken({
          email: "owner@example.com",
          email_verified: true,
          aud: "some-other-client",
        }),
      })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("GMAIL_ID_TOKEN_MALFORMED");
  });

  it("fails OAUTH_TOKEN_EXCHANGE_FAILED on a non-2xx token response", async () => {
    const fetcher = (async () =>
      new Response("nope", { status: 400 })) as unknown as typeof fetch;

    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
  });

  it("fails CONFIG_MISSING when client env is unset", async () => {
    delete process.env["GOOGLE_OAUTH_CLIENT_ID"];
    const fetcher = (async () => jsonResponse({})) as unknown as typeof fetch;
    const result = await exchangeGoogleCode({
      provider: "gmail",
      code: "auth-code",
      redirectUri: "https://app.example/oauth/gmail/callback",
      fetcher,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CONFIG_MISSING");
  });
});
