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
// Discord OAuth token exchange. This is intentionally user OAuth only for the no-bot Discord
// connector. It exchanges the authorization code, then calls /users/@me with the user access token to
// resolve a stable Discord user id for ProviderAccount.externalAccountId. No bot token is requested.
// ---------------------------------------------------------------------------

const DiscordTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const DiscordUserResponseSchema = z
  .object({
    id: z.string().min(1),
    username: z.string().optional(),
    global_name: z.string().nullable().optional(),
  })
  .passthrough();

export type DiscordTokenExchangeResult = {
  accessToken: string;
  refreshToken?: string;
  userId: string;
  displayName: string;
  expiresAt: string;
  scopes: string[];
};

export async function exchangeDiscordCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<DiscordTokenExchangeResult>> {
  const config = getOAuthConfig("discord");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for discord", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET not configured", statusHint: 500 });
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
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Discord token endpoint returned ${response.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let parsed: z.infer<typeof DiscordTokenResponseSchema>;
  try {
    parsed = DiscordTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  let profileResponse: Response;
  try {
    profileResponse = await fetcher(env.profileUrl, {
      headers: {
        authorization: `Bearer ${parsed.access_token}`,
        accept: "application/json",
      },
    });
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_FETCH_FAILED", message: cause instanceof Error ? cause.message : "profile fetch failed", statusHint: 502 });
  }
  if (!profileResponse.ok) {
    const text = await profileResponse.text().catch(() => "");
    return err({ code: "OAUTH_PROFILE_FETCH_FAILED", message: `Discord profile endpoint returned ${profileResponse.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let user: z.infer<typeof DiscordUserResponseSchema>;
  try {
    user = DiscordUserResponseSchema.parse(await profileResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed profile response", statusHint: 502 });
  }

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];

  return ok({
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    userId: user.id,
    displayName: user.global_name ?? user.username ?? user.id,
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 604800) * 1_000,
    ).toISOString(),
    scopes,
  });
}

// ---------------------------------------------------------------------------
// Microsoft identity platform OAuth exchange for the read-only Microsoft 365 connector. The access
// token is used once to resolve a stable Graph user id from /me; the refresh token is written to the
// vault by the API callback and is never persisted in the database.
// ---------------------------------------------------------------------------

const MicrosoftTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const MicrosoftUserResponseSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().nullable().optional(),
    userPrincipalName: z.string().nullable().optional(),
    mail: z.string().nullable().optional(),
  })
  .passthrough();

export type Microsoft365TokenExchangeResult = {
  accessToken: string;
  refreshToken: string;
  userId: string;
  displayName: string;
  expiresAt: string;
  scopes: string[];
};

export async function exchangeMicrosoft365Code({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<Microsoft365TokenExchangeResult>> {
  const config = getOAuthConfig("microsoft-365");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for microsoft-365", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET not configured", statusHint: 500 });
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: env.clientId,
    client_secret: env.clientSecret,
    scope: config.scopes.join(" "),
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
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Microsoft token endpoint returned ${response.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let parsed: z.infer<typeof MicrosoftTokenResponseSchema>;
  try {
    parsed = MicrosoftTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }
  if (!parsed.refresh_token) {
    return err({
      code: "OAUTH_REFRESH_TOKEN_MISSING",
      message: "Microsoft did not return a refresh_token; ensure offline_access is requested.",
      statusHint: 502,
    });
  }

  let profileResponse: Response;
  try {
    profileResponse = await fetcher(env.profileUrl, {
      headers: {
        authorization: `Bearer ${parsed.access_token}`,
        accept: "application/json",
      },
    });
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_FETCH_FAILED", message: cause instanceof Error ? cause.message : "profile fetch failed", statusHint: 502 });
  }
  if (!profileResponse.ok) {
    const text = await profileResponse.text().catch(() => "");
    return err({ code: "OAUTH_PROFILE_FETCH_FAILED", message: `Microsoft profile endpoint returned ${profileResponse.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let user: z.infer<typeof MicrosoftUserResponseSchema>;
  try {
    user = MicrosoftUserResponseSchema.parse(await profileResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed profile response", statusHint: 502 });
  }

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];
  const displayName = user.displayName ?? user.mail ?? user.userPrincipalName ?? user.id;

  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    userId: user.id,
    displayName,
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 3600) * 1_000,
    ).toISOString(),
    scopes,
  });
}
