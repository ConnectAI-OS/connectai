// Exchange a Google OAuth authorization_code for a refresh + access token, then resolve the
// connected mailbox address from the OIDC id_token returned by Google. Lifted-adapted from the
// Stafr email/oauth/token-exchange.ts (`exchangeGmailCode` + `extractEmailFromIdToken`). The
// Microsoft path is dropped. The function is parameterized by provider config so it serves both
// `gmail` and `google-calendar` (both Google clients return an id_token under `openid email`).
//
// AppResult<T> at the boundary so the callback route branches on `.ok` instead of try/catch. The
// fetcher is injectable for tests.
//
// Why id_token, not the profile endpoint: `openid email` makes Google include an OIDC id_token
// whose payload has the verified `email` claim. The token came straight from Google's token
// endpoint over HTTPS in response to a request authenticated with our client_secret, so the
// payload is trusted without signature verification (per Google's OAuth guide). No second HTTP
// round-trip required.

import { z } from "zod";
import { ok, err, type AppResult } from "@connectai/result";
import { GMAIL_OMNICHANNEL_SCOPES } from "../gmail/scopes.js";
import {
  getOAuthConfig,
  getOAuthEnv,
  type OAuthProvider,
} from "./platforms.js";

// Decode the middle segment of an OIDC id_token JWS. Returns null on any structural / encoding
// error so the caller surfaces a typed error rather than throwing.
//
// No signature verification: the token came straight from Google's token endpoint over an
// authenticated HTTPS exchange (our client_secret), so the payload is trusted without re-verifying
// the JWS signature (per Google's OAuth guide).
//
// sc-2: even so, we gate on the SECURITY-relevant claims of the payload:
//   - `email_verified === true`: hard-reject an unverified email, so we never key a credential /
//     mailbox on an address Google has not confirmed the user controls.
//   - `aud === clientId`: assert the token was minted FOR our client, defending against a token
//     issued for a different audience being replayed into our exchange.
function extractEmailFromIdToken(
  idToken: string,
  clientId: string,
): string | null {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    // aud must match our client (Google sets aud to the client_id the token was issued for).
    if (payload["aud"] !== clientId) return null;
    // email_verified must be the boolean true (reject false, "true", or absent).
    if (payload["email_verified"] !== true) return null;
    const email = payload["email"];
    return typeof email === "string" && email.length > 0 ? email : null;
  } catch {
    return null;
  }
}

export type GoogleTokenExchangeResult = {
  refreshToken: string;
  accessToken: string;
  emailAddress: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
  scopes: string[];
};

const GoogleTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
    id_token: z.string().optional(),
  })
  .passthrough();

export async function exchangeGoogleCode({
  provider,
  code,
  redirectUri,
  fetcher = fetch,
}: {
  provider: OAuthProvider;
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<GoogleTokenExchangeResult>> {
  const config = getOAuthConfig(provider);
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: `OAuth provider config missing for ${provider}`,
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: env.clientId,
    client_secret: env.clientSecret,
  });

  let tokenResponse: Response;
  try {
    tokenResponse = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: cause instanceof Error ? cause.message : "token exchange fetch failed",
      statusHint: 502,
    });
  }

  if (!tokenResponse.ok) {
    const text = await tokenResponse.text().catch(() => "");
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: `Google token endpoint returned ${tokenResponse.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof GoogleTokenResponseSchema>;
  try {
    parsed = GoogleTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed token response",
      statusHint: 502,
    });
  }

  if (!parsed.refresh_token) {
    // Google omits refresh_token if the user has previously consented and we did NOT pass
    // prompt=consent on the authorize URL. Fail loud so the operator sees the misconfiguration
    // rather than silently ending up with a credential that cannot refresh.
    return err({
      code: "OAUTH_REFRESH_TOKEN_MISSING",
      message:
        "Google did not return a refresh_token; ensure the authorize URL passes " +
        "`access_type=offline` and `prompt=consent`.",
      statusHint: 502,
    });
  }

  // Resolve the connected mailbox from the OIDC id_token rather than a profile round-trip.
  if (!parsed.id_token) {
    return err({
      code: "GMAIL_ID_TOKEN_MISSING",
      message:
        "Google did not return an id_token; ensure the authorize URL requests both " +
        "`openid` and `email` scopes.",
      statusHint: 502,
    });
  }
  const emailAddress = extractEmailFromIdToken(parsed.id_token, env.clientId);
  if (!emailAddress) {
    return err({
      code: "GMAIL_ID_TOKEN_MALFORMED",
      message:
        "Google id_token did not yield a usable, verified `email` claim for this client " +
        "(requires aud === client_id and email_verified === true).",
      statusHint: 502,
    });
  }

  const expiresAt = new Date(
    Date.now() + (parsed.expires_in ?? 3600) * 1_000,
  ).toISOString();
  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];

  return ok({
    refreshToken: parsed.refresh_token,
    accessToken: parsed.access_token,
    emailAddress,
    expiresAt,
    scopes: scopes.length > 0 ? scopes : [...GMAIL_OMNICHANNEL_SCOPES],
  });
}

// ---------------------------------------------------------------------------
// Slack OAuth v2 token exchange. POST oauth.v2.access with the form-encoded code + client creds.
// Slack returns the bot token (access_token, xoxb), the granted scope string, the team, and the
// authed user's token. No refresh token (Slack tokens do not expire on a timer). Slack returns HTTP
// 200 with { ok: false, error } on failure, so the result is read from the body, not the status.
// The fetcher is injectable for tests (the same code path runs in prod and test).
// ---------------------------------------------------------------------------

const SlackTokenResponseSchema = z
  .object({
    ok: z.boolean(),
    error: z.string().optional(),
    access_token: z.string().optional(),
    token_type: z.string().optional(),
    scope: z.string().optional(),
    bot_user_id: z.string().optional(),
    team: z.object({ id: z.string(), name: z.string().optional() }).optional(),
    authed_user: z
      .object({ id: z.string().optional(), access_token: z.string().optional() })
      .optional(),
  })
  .passthrough();

export type SlackTokenExchangeResult = {
  botToken: string;
  userToken?: string;
  teamId: string;
  teamName: string;
  scopes: string[];
};

export async function exchangeSlackCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<SlackTokenExchangeResult>> {
  const config = getOAuthConfig("slack");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for slack", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "SLACK_CLIENT_ID / SLACK_CLIENT_SECRET not configured", statusHint: 500 });
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: env.clientId,
    client_secret: env.clientSecret,
  });

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }

  let parsed: z.infer<typeof SlackTokenResponseSchema>;
  try {
    parsed = SlackTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }
  if (!parsed.ok || !parsed.access_token || !parsed.team) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Slack oauth.v2.access failed: ${parsed.error ?? "missing token/team"}`, statusHint: 502 });
  }
  const scopes = parsed.scope
    ? parsed.scope.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  return ok({
    botToken: parsed.access_token,
    ...(parsed.authed_user?.access_token ? { userToken: parsed.authed_user.access_token } : {}),
    teamId: parsed.team.id,
    teamName: parsed.team.name ?? parsed.team.id,
    scopes,
  });
}

// ---------------------------------------------------------------------------
// Notion OAuth token exchange. POST /v1/oauth/token with HTTP Basic auth (client_id:client_secret)
// and a JSON body { grant_type, code, redirect_uri }. Notion returns the bot access_token, the
// bot_id, and the workspace. No granular scopes. The fetcher is injectable for tests.
// ---------------------------------------------------------------------------

const NotionTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    bot_id: z.string().optional(),
    workspace_id: z.string().min(1),
    workspace_name: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type NotionTokenExchangeResult = {
  accessToken: string;
  botId?: string;
  workspaceId: string;
  workspaceName: string;
};

export async function exchangeNotionCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<NotionTokenExchangeResult>> {
  const config = getOAuthConfig("notion");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for notion", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "NOTION_CLIENT_ID / NOTION_CLIENT_SECRET not configured", statusHint: 500 });
  }
  const basic = Buffer.from(`${env.clientId}:${env.clientSecret}`).toString("base64");

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${basic}` },
      body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Notion token endpoint returned ${response.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }
  let parsed: z.infer<typeof NotionTokenResponseSchema>;
  try {
    parsed = NotionTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }
  return ok({
    accessToken: parsed.access_token,
    ...(parsed.bot_id ? { botId: parsed.bot_id } : {}),
    workspaceId: parsed.workspace_id,
    workspaceName: parsed.workspace_name ?? parsed.workspace_id,
  });
}

// ---------------------------------------------------------------------------
// QuickBooks Online OAuth token exchange and refresh. Intuit returns the realmId on the callback URL,
// not in the token body. Access tokens are short-lived and refresh tokens can rotate, so the live
// factory writes a returned replacement refresh token back to the vault.
// ---------------------------------------------------------------------------

const QuickBooksOnlineTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    x_refresh_token_expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type QuickBooksOnlineTokenExchangeResult = {
  accessToken: string;
  refreshToken: string;
  realmId: string;
  expiresAt: string;
  xRefreshTokenExpiresAt?: string;
  scopes: string[];
};

export type QuickBooksOnlineAccessTokenRefresh = {
  accessToken: string;
  expiresAt: string;
  refreshToken?: string;
  xRefreshTokenExpiresAt?: string;
};

function quickBooksOnlineBasicAuth(): AppResult<string> {
  const config = getOAuthConfig("quickbooks-online");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for quickbooks-online",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "INTUIT_CLIENT_ID / INTUIT_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }
  return ok(Buffer.from(`${env.clientId}:${env.clientSecret}`).toString("base64"));
}

function quickBooksOnlineTokenUrl(): AppResult<string> {
  const config = getOAuthConfig("quickbooks-online");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for quickbooks-online",
      statusHint: 500,
    });
  }
  return ok(getOAuthEnv(config).tokenUrl);
}

function expiresAt(seconds: number | undefined): string {
  return new Date(Date.now() + (seconds ?? 3600) * 1_000).toISOString();
}

function scopesFrom(scope: string | undefined): string[] {
  return scope && scope.length > 0
    ? scope.split(/\s+/).filter(Boolean)
    : ["com.intuit.quickbooks.accounting"];
}

export async function exchangeQuickBooksOnlineCode({
  code,
  redirectUri,
  realmId,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  realmId?: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<QuickBooksOnlineTokenExchangeResult>> {
  if (!realmId) {
    return err({
      code: "QUICKBOOKS_REALM_ID_MISSING",
      message: "QuickBooks Online callback did not include a realmId.",
      statusHint: 400,
    });
  }
  const basic = quickBooksOnlineBasicAuth();
  if (!basic.ok) return basic;
  const tokenUrl = quickBooksOnlineTokenUrl();
  if (!tokenUrl.ok) return tokenUrl;

  let response: Response;
  try {
    response = await fetcher(tokenUrl.data, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic.data}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: cause instanceof Error ? cause.message : "token exchange fetch failed",
      statusHint: 502,
    });
  }
  if (!response.ok) {
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: `QuickBooks Online token endpoint returned HTTP ${response.status}`,
      statusHint: 502,
    });
  }
  let parsed: z.infer<typeof QuickBooksOnlineTokenResponseSchema>;
  try {
    parsed = QuickBooksOnlineTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed token response",
      statusHint: 502,
    });
  }
  if (!parsed.refresh_token) {
    return err({
      code: "OAUTH_REFRESH_TOKEN_MISSING",
      message: "QuickBooks Online did not return a refresh_token.",
      statusHint: 502,
    });
  }
  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    realmId,
    expiresAt: expiresAt(parsed.expires_in),
    ...(parsed.x_refresh_token_expires_in
      ? { xRefreshTokenExpiresAt: expiresAt(parsed.x_refresh_token_expires_in) }
      : {}),
    scopes: scopesFrom(parsed.scope),
  });
}

export async function refreshQuickBooksOnlineAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<QuickBooksOnlineAccessTokenRefresh>> {
  const basic = quickBooksOnlineBasicAuth();
  if (!basic.ok) return basic;
  const tokenUrl = quickBooksOnlineTokenUrl();
  if (!tokenUrl.ok) return tokenUrl;

  let response: Response;
  try {
    response = await fetcher(tokenUrl.data, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic.data}`,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: cause instanceof Error ? cause.message : "refresh fetch failed",
      statusHint: 502,
    });
  }
  if (!response.ok) {
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `QuickBooks Online token endpoint returned HTTP ${response.status}`,
      statusHint: 502,
    });
  }
  let parsed: z.infer<typeof QuickBooksOnlineTokenResponseSchema>;
  try {
    parsed = QuickBooksOnlineTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed refresh response",
      statusHint: 502,
    });
  }
  return ok({
    accessToken: parsed.access_token,
    expiresAt: expiresAt(parsed.expires_in),
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    ...(parsed.x_refresh_token_expires_in
      ? { xRefreshTokenExpiresAt: expiresAt(parsed.x_refresh_token_expires_in) }
      : {}),
  });
}
