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
import { ATTIO_REQUIRED_READ_SCOPES } from "../connectors/attio/scopes.js";
import {
  getOAuthConfig,
  getOAuthEnv,
  type OAuthProvider,
} from "./platforms.js";

type GoogleOAuthProvider = Extract<OAuthProvider, "gmail" | "google-calendar">;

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

export type GitHubTokenExchangeResult = {
  accessToken: string;
  userId: string;
  login: string;
  accountUrl: string;
  displayName: string;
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
  provider: GoogleOAuthProvider;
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

const GitHubTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const GitHubUserResponseSchema = z
  .object({
    id: z.union([z.number().int().positive(), z.string().min(1)]),
    login: z.string().min(1),
    html_url: z.string().url().optional(),
    name: z.string().nullable().optional(),
  })
  .passthrough();

export async function exchangeGitHubCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<GitHubTokenExchangeResult>> {
  const config = getOAuthConfig("github");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for github",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  const body = new URLSearchParams({
    client_id: env.clientId,
    client_secret: env.clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  let tokenResponse: Response;
  try {
    tokenResponse = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: cause instanceof Error ? cause.message : "GitHub token exchange fetch failed",
      statusHint: 502,
    });
  }

  if (!tokenResponse.ok) {
    const text = await tokenResponse.text().catch(() => "");
    return err({
      code: "OAUTH_TOKEN_EXCHANGE_FAILED",
      message: `GitHub token endpoint returned ${tokenResponse.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let token: z.infer<typeof GitHubTokenResponseSchema>;
  try {
    token = GitHubTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({
      code: "OAUTH_TOKEN_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed GitHub token response",
      statusHint: 502,
    });
  }

  let profileResponse: Response;
  try {
    profileResponse = await fetcher(env.profileUrl, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token.access_token}`,
      },
    });
  } catch (cause) {
    return err({
      code: "OAUTH_PROFILE_FAILED",
      message: cause instanceof Error ? cause.message : "GitHub profile fetch failed",
      statusHint: 502,
    });
  }

  if (!profileResponse.ok) {
    const text = await profileResponse.text().catch(() => "");
    return err({
      code: "OAUTH_PROFILE_FAILED",
      message: `GitHub profile endpoint returned ${profileResponse.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let profile: z.infer<typeof GitHubUserResponseSchema>;
  try {
    profile = GitHubUserResponseSchema.parse(await profileResponse.json());
  } catch (cause) {
    return err({
      code: "OAUTH_PROFILE_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed GitHub profile response",
      statusHint: 502,
    });
  }

  const scopes =
    typeof token.scope === "string" && token.scope.length > 0
      ? token.scope.split(",").map((scope) => scope.trim()).filter(Boolean)
      : [...config.scopes];

  return ok({
    accessToken: token.access_token,
    userId: String(profile.id),
    login: profile.login,
    accountUrl: profile.html_url ?? `https://github.com/${profile.login}`,
    displayName: profile.name ?? profile.login,
    scopes: scopes.length > 0 ? scopes : [...config.scopes],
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
// Calendly OAuth token exchange. POST /oauth/token with the form-encoded code + client creds, then
// call /users/me with the access token so the ProviderAccount can be keyed to the connected user URI.
// Access tokens expire on a timer; the refresh token is stored in the vault with the access token so
// a later refresh loop can rotate it. The fetcher is injectable for tests.
// ---------------------------------------------------------------------------

const CalendlyTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
    owner: z.string().optional(),
    organization: z.string().optional(),
  })
  .passthrough();

const CalendlyCurrentUserResponseSchema = z
  .object({
    resource: z
      .object({
        uri: z.string().min(1),
        name: z.string().optional(),
        current_organization: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type CalendlyTokenExchangeResult = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
  userUri: string;
  userName?: string;
  organizationUri?: string;
  scopes: string[];
};

export async function exchangeCalendlyCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<CalendlyTokenExchangeResult>> {
  const config = getOAuthConfig("calendly");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for calendly", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "CALENDLY_CLIENT_ID / CALENDLY_CLIENT_SECRET not configured", statusHint: 500 });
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
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!tokenResponse.ok) {
    await tokenResponse.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Calendly token endpoint returned HTTP ${tokenResponse.status}`, statusHint: 502 });
  }

  let parsed: z.infer<typeof CalendlyTokenResponseSchema>;
  try {
    parsed = CalendlyTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  let userResponse: Response;
  try {
    userResponse = await fetcher(env.profileUrl, {
      headers: { authorization: `Bearer ${parsed.access_token}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: cause instanceof Error ? cause.message : "Calendly /users/me fetch failed", statusHint: 502 });
  }
  if (!userResponse.ok) {
    await userResponse.text().catch(() => "");
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: `Calendly /users/me returned HTTP ${userResponse.status}`, statusHint: 502 });
  }

  let user: z.infer<typeof CalendlyCurrentUserResponseSchema>;
  try {
    user = CalendlyCurrentUserResponseSchema.parse(await userResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed Calendly /users/me response", statusHint: 502 });
  }

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/[,\s]+/).map((scope) => scope.trim()).filter(Boolean)
      : [...config.scopes];
  const expiresAt = new Date(Date.now() + (parsed.expires_in ?? 7200) * 1_000).toISOString();

  return ok({
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    expiresAt,
    userUri: user.resource.uri,
    ...(user.resource.name ? { userName: user.resource.name } : {}),
    ...(user.resource.current_organization ?? parsed.organization
      ? { organizationUri: user.resource.current_organization ?? parsed.organization }
      : {}),
    scopes,
  });
}


// ---------------------------------------------------------------------------
// Linear OAuth token exchange. POST /oauth/token with a form-encoded authorization_code exchange.
// Linear returns a 24-hour access token plus refresh token; after exchange we perform one minimal
// GraphQL viewer query to resolve the workspace organization id/urlKey for ProviderAccount identity.
// The fetcher is injectable for tests.
// ---------------------------------------------------------------------------

const LinearTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    scope: z.union([z.string(), z.array(z.string())]).optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const LinearViewerResponseSchema = z
  .object({
    data: z
      .object({
        viewer: z.object({
          id: z.string().min(1),
          organization: z.object({
            id: z.string().min(1),
            urlKey: z.string().min(1).optional(),
          }),
        }),
      })
      .optional(),
    errors: z.array(z.unknown()).optional(),
  })
  .passthrough();

export type LinearTokenExchangeResult = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  scopes: string[];
  userId: string;
  organizationId: string;
  organizationUrlKey?: string;
};

function parseLinearScopes(scope: string | string[] | undefined): string[] {
  if (Array.isArray(scope)) return scope.map((s) => s.trim()).filter(Boolean);
  if (typeof scope === "string" && scope.length > 0) {
    return scope.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  return ["read"];
}

export async function exchangeLinearCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<LinearTokenExchangeResult>> {
  const config = getOAuthConfig("linear");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for linear", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "LINEAR_CLIENT_ID / LINEAR_CLIENT_SECRET not configured", statusHint: 500 });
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
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!tokenResponse.ok) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Linear token endpoint returned ${tokenResponse.status}.`, statusHint: 502 });
  }

  let parsed: z.infer<typeof LinearTokenResponseSchema>;
  try {
    parsed = LinearTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  let viewerResponse: Response;
  try {
    viewerResponse = await fetcher(env.profileUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${parsed.access_token}`,
      },
      body: JSON.stringify({
        query: "query ConnectAILinearOAuthViewer { viewer { id organization { id urlKey } } }",
      }),
    });
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: cause instanceof Error ? cause.message : "Linear viewer lookup failed", statusHint: 502 });
  }
  if (!viewerResponse.ok) {
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: `Linear viewer lookup returned ${viewerResponse.status}.`, statusHint: 502 });
  }

  let viewer: z.infer<typeof LinearViewerResponseSchema>;
  try {
    viewer = LinearViewerResponseSchema.parse(await viewerResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed Linear viewer response", statusHint: 502 });
  }
  if (viewer.errors?.length || !viewer.data?.viewer.organization.id) {
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: "Linear viewer response did not include an organization id.", statusHint: 502 });
  }

  const expiresAt = new Date(
    Date.now() + (parsed.expires_in ?? 86_399) * 1_000,
  ).toISOString();
  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt,
    scopes: parseLinearScopes(parsed.scope),
    userId: viewer.data.viewer.id,
    organizationId: viewer.data.viewer.organization.id,
    ...(viewer.data.viewer.organization.urlKey ? { organizationUrlKey: viewer.data.viewer.organization.urlKey } : {}),
  });
}


// ---------------------------------------------------------------------------
// Intercom OAuth token exchange. POST /auth/eagle/token with code + client creds, then call /me with
// the bearer token to resolve the Intercom app id. The /me response includes admin name/email and app
// name, but this exchange deliberately returns only the non-sensitive app id and region metadata.
// ---------------------------------------------------------------------------

const IntercomTokenResponseSchema = z
  .object({
    token_type: z.string().optional(),
    token: z.string().optional(),
    access_token: z.string().optional(),
  })
  .passthrough();

const IntercomMeResponseSchema = z
  .object({
    app: z
      .object({
        id_code: z.string().min(1).optional(),
        region: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type IntercomTokenExchangeResult = {
  accessToken: string;
  workspaceId: string;
  region?: string;
  scopes: string[];
};

export async function exchangeIntercomCode({
  code,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<IntercomTokenExchangeResult>> {
  const config = getOAuthConfig("intercom");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for intercom", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "INTERCOM_CLIENT_ID / INTERCOM_CLIENT_SECRET not configured", statusHint: 500 });
  }

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: env.clientId,
        client_secret: env.clientSecret,
      }),
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!response.ok) {
    await response.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Intercom token endpoint returned HTTP ${response.status}`, statusHint: 502 });
  }

  let parsed: z.infer<typeof IntercomTokenResponseSchema>;
  try {
    parsed = IntercomTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  const accessToken = parsed.access_token ?? parsed.token;
  if (!accessToken) {
    return err({
      code: "OAUTH_TOKEN_RESPONSE_MALFORMED",
      message: "Intercom token response did not include an access token.",
      statusHint: 502,
    });
  }

  let meResponse: Response;
  try {
    meResponse = await fetcher(env.profileUrl, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
        "intercom-version": "2.15",
      },
    });
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_FAILED", message: cause instanceof Error ? cause.message : "Intercom /me fetch failed", statusHint: 502 });
  }
  if (!meResponse.ok) {
    await meResponse.text().catch(() => "");
    return err({ code: "OAUTH_PROFILE_FAILED", message: `Intercom /me returned HTTP ${meResponse.status}`, statusHint: 502 });
  }

  let me: z.infer<typeof IntercomMeResponseSchema>;
  try {
    me = IntercomMeResponseSchema.parse(await meResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed Intercom /me response", statusHint: 502 });
  }

  const workspaceId = me.app?.id_code;
  if (!workspaceId) {
    return err({
      code: "OAUTH_PROFILE_RESPONSE_MALFORMED",
      message: "Intercom /me did not include app.id_code.",
      statusHint: 502,
    });
  }

  return ok({
    accessToken,
    workspaceId,
    ...(me.app?.region ? { region: me.app.region } : {}),
    scopes: [...config.scopes],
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


// ---------------------------------------------------------------------------
// Jira OAuth 2.0 3LO token exchange. Atlassian issues an access token plus a rotating refresh token
// when offline_access is requested. After exchanging the authorization code, resolve the Jira Cloud
// site cloudId through accessible-resources. The access token is not persisted.
// ---------------------------------------------------------------------------

const JiraTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

const JiraAccessibleResourceSchema = z
  .object({
    id: z.string().min(1),
    url: z.string().url().optional(),
    name: z.string().optional(),
    scopes: z.array(z.string()).optional(),
  })
  .passthrough();

export type JiraTokenExchangeResult = {
  refreshToken: string;
  accessToken: string;
  cloudId: string;
  siteUrl?: string;
  expiresAt: string;
  scopes: string[];
};

function hasJiraScope(resource: z.infer<typeof JiraAccessibleResourceSchema>): boolean {
  return (resource.scopes ?? []).some((scope) => scope.includes(":jira"));
}

export async function exchangeJiraCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<JiraTokenExchangeResult>> {
  const config = getOAuthConfig("jira");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for jira", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "JIRA_CLIENT_ID / JIRA_CLIENT_SECRET not configured", statusHint: 500 });
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: env.clientId,
        client_secret: env.clientSecret,
      }),
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!tokenResponse.ok) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Jira OAuth token exchange failed with HTTP ${tokenResponse.status}.`, statusHint: 502 });
  }

  let parsed: z.infer<typeof JiraTokenResponseSchema>;
  try {
    parsed = JiraTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }
  if (!parsed.refresh_token) {
    return err({ code: "OAUTH_REFRESH_TOKEN_MISSING", message: "Jira did not return a refresh_token; ensure offline_access is requested.", statusHint: 502 });
  }

  let resourcesResponse: Response;
  try {
    resourcesResponse = await fetcher(env.profileUrl, {
      headers: { authorization: `Bearer ${parsed.access_token}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({ code: "JIRA_ACCESSIBLE_RESOURCES_FAILED", message: cause instanceof Error ? cause.message : "accessible-resources fetch failed", statusHint: 502 });
  }
  if (!resourcesResponse.ok) {
    return err({ code: "JIRA_ACCESSIBLE_RESOURCES_FAILED", message: `Jira accessible-resources request failed with HTTP ${resourcesResponse.status}.`, statusHint: 502 });
  }

  let resources: Array<z.infer<typeof JiraAccessibleResourceSchema>>;
  try {
    const raw = await resourcesResponse.json();
    resources = z.array(JiraAccessibleResourceSchema).parse(raw);
  } catch (cause) {
    return err({ code: "JIRA_ACCESSIBLE_RESOURCES_MALFORMED", message: cause instanceof Error ? cause.message : "malformed accessible-resources response", statusHint: 502 });
  }
  const resource = resources.find(hasJiraScope) ?? resources[0];
  if (!resource) {
    return err({ code: "JIRA_CLOUD_ID_MISSING", message: "Jira OAuth grant did not expose an accessible Jira Cloud site.", statusHint: 502 });
  }

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];
  const expiresAt = new Date(
    Date.now() + (parsed.expires_in ?? 3600) * 1_000,
  ).toISOString();

  return ok({
    refreshToken: parsed.refresh_token,
    accessToken: parsed.access_token,
    cloudId: resource.id,
    ...(resource.url ? { siteUrl: resource.url } : {}),
    expiresAt,
    scopes,
  });
}


// ---------------------------------------------------------------------------
// Zoom OAuth token exchange. POST /oauth/token with HTTP Basic auth, then resolve the connected
// Zoom user id from /users/me. Email is intentionally not returned to the caller.
// ---------------------------------------------------------------------------

const ZoomTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
    api_url: z.string().optional(),
  })
  .passthrough();

const ZoomUserResponseSchema = z
  .object({
    id: z.string().min(1),
    account_id: z.string().optional(),
  })
  .passthrough();

export type ZoomTokenExchangeResult = {
  refreshToken: string;
  accessToken: string;
  userId: string;
  accountId?: string;
  expiresAt: string;
  scopes: string[];
};

export async function exchangeZoomCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<ZoomTokenExchangeResult>> {
  const config = getOAuthConfig("zoom");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for zoom", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET not configured", statusHint: 500 });
  }
  const basic = Buffer.from(`${env.clientId}:${env.clientSecret}`).toString("base64");

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!response.ok) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Zoom token endpoint returned HTTP ${response.status}.`, statusHint: 502 });
  }

  let parsed: z.infer<typeof ZoomTokenResponseSchema>;
  try {
    parsed = ZoomTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }
  if (!parsed.refresh_token) {
    return err({
      code: "OAUTH_REFRESH_TOKEN_MISSING",
      message: "Zoom did not return a refresh_token; re-run OAuth authorization.",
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
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: cause instanceof Error ? cause.message : "Zoom profile fetch failed", statusHint: 502 });
  }
  if (!profileResponse.ok) {
    return err({ code: "OAUTH_PROFILE_LOOKUP_FAILED", message: `Zoom profile endpoint returned HTTP ${profileResponse.status}.`, statusHint: 502 });
  }

  let profile: z.infer<typeof ZoomUserResponseSchema>;
  try {
    profile = ZoomUserResponseSchema.parse(await profileResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_PROFILE_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed Zoom profile response", statusHint: 502 });
  }

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];

  return ok({
    refreshToken: parsed.refresh_token,
    accessToken: parsed.access_token,
    userId: profile.id,
    ...(profile.account_id ? { accountId: profile.account_id } : {}),
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 3600) * 1_000).toISOString(),
    scopes,
  });
}


// ---------------------------------------------------------------------------
// Stripe Apps OAuth token exchange. POST /v1/oauth/token with the form-encoded
// authorization code and app client credentials. The response returns an access
// token for the installed Stripe account, a refresh token, and the Stripe
// account id. Object permissions are declared in the Stripe App manifest.
// ---------------------------------------------------------------------------

const StripeTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    stripe_user_id: z.string().min(1),
    livemode: z.boolean().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type StripeTokenExchangeResult = {
  accessToken: string;
  refreshToken: string;
  stripeAccountId: string;
  livemode: boolean;
  scopes: string[];
};

export async function exchangeStripeCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<StripeTokenExchangeResult>> {
  const config = getOAuthConfig('stripe');
  if (!config) {
    return err({
      code: 'CONFIG_MISSING',
      message: 'OAuth provider config missing for stripe',
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: 'CONFIG_MISSING',
      message: 'STRIPE_CLIENT_ID / STRIPE_CLIENT_SECRET not configured',
      statusHint: 500,
    });
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: env.clientId,
    client_secret: env.clientSecret,
  });

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
  } catch (cause) {
    return err({
      code: 'OAUTH_TOKEN_EXCHANGE_FAILED',
      message: cause instanceof Error ? cause.message : 'token exchange fetch failed',
      statusHint: 502,
    });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    return err({
      code: 'OAUTH_TOKEN_EXCHANGE_FAILED',
      message: `Stripe token endpoint returned ${response.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof StripeTokenResponseSchema>;
  try {
    parsed = StripeTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: 'OAUTH_TOKEN_RESPONSE_MALFORMED',
      message: cause instanceof Error ? cause.message : 'malformed token response',
      statusHint: 502,
    });
  }
  const scopes =
    typeof parsed.scope === 'string' && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];
  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    stripeAccountId: parsed.stripe_user_id,
    livemode: parsed.livemode ?? false,
    scopes,
  });
}


// ---------------------------------------------------------------------------
// Attio OAuth token exchange. POST /oauth/token with form data, then introspect the returned bearer
// token to resolve the workspace id and granted scopes. Attio access tokens authorize one workspace.
// ---------------------------------------------------------------------------

const AttioTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    token_type: z.string().optional(),
  })
  .passthrough();

const AttioIntrospectResponseSchema = z
  .object({
    active: z.boolean(),
    scope: z.string().optional(),
    workspace_id: z.string().optional(),
    workspace_slug: z.string().optional(),
  })
  .passthrough();

export type AttioTokenExchangeResult = {
  accessToken: string;
  workspaceId: string;
  scopes: string[];
};

export async function exchangeAttioCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<AttioTokenExchangeResult>> {
  const config = getOAuthConfig("attio");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for attio", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "ATTIO_CLIENT_ID / ATTIO_CLIENT_SECRET not configured", statusHint: 500 });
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
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "token exchange fetch failed", statusHint: 502 });
  }
  if (!tokenResponse.ok) {
    const text = await tokenResponse.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Attio token endpoint returned ${tokenResponse.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let token: z.infer<typeof AttioTokenResponseSchema>;
  try {
    token = AttioTokenResponseSchema.parse(await tokenResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  let introspectResponse: Response;
  try {
    introspectResponse = await fetcher(env.profileUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: cause instanceof Error ? cause.message : "introspection fetch failed", statusHint: 502 });
  }
  if (!introspectResponse.ok) {
    const text = await introspectResponse.text().catch(() => "");
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `Attio introspect endpoint returned ${introspectResponse.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let introspection: z.infer<typeof AttioIntrospectResponseSchema>;
  try {
    introspection = AttioIntrospectResponseSchema.parse(await introspectResponse.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed introspection response", statusHint: 502 });
  }
  if (introspection.active !== true) {
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: "Attio introspection returned inactive token.", statusHint: 502 });
  }

  const scopes = introspection.scope
    ? introspection.scope.split(/\s+/).filter(Boolean)
    : [...ATTIO_REQUIRED_READ_SCOPES];

  return ok({
    accessToken: token.access_token,
    workspaceId: introspection.workspace_id ?? introspection.workspace_slug ?? "attio-workspace",
    scopes,
  });
}


// ---------------------------------------------------------------------------
// HubSpot OAuth 2026-03 token exchange. POST /oauth/2026-03/token with a
// form-encoded authorization_code grant. HubSpot returns a short-lived access token, a refresh
// token, hub_id, and granted scopes. Only the refresh token, hub id, and scopes are stored by the
// API callback. Access token stays in memory.
// ---------------------------------------------------------------------------

const HubSpotTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    token_type: z.string().optional(),
    hub_id: z.union([z.string(), z.number()]),
    scopes: z.array(z.string()).optional(),
    scope: z.string().optional(),
  })
  .passthrough();

export type HubSpotTokenExchangeResult = {
  refreshToken: string;
  accessToken: string;
  hubId: string;
  expiresAt: string;
  scopes: string[];
};

function parseHubSpotScopes(
  parsed: { scopes?: string[]; scope?: string },
  fallback: readonly string[],
): string[] {
  if (Array.isArray(parsed.scopes) && parsed.scopes.length > 0) return [...parsed.scopes];
  if (typeof parsed.scope === "string" && parsed.scope.length > 0) {
    return parsed.scope.split(/\s+/).filter(Boolean);
  }
  return [...fallback];
}

export async function exchangeHubSpotCode({
  code,
  redirectUri,
  fetcher = fetch,
}: {
  code: string;
  redirectUri: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<HubSpotTokenExchangeResult>> {
  const config = getOAuthConfig("hubspot");
  if (!config) {
    return err({ code: "CONFIG_MISSING", message: "OAuth provider config missing for hubspot", statusHint: 500 });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({ code: "CONFIG_MISSING", message: "HUBSPOT_CLIENT_ID / HUBSPOT_CLIENT_SECRET not configured", statusHint: 500 });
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
    return err({ code: "OAUTH_TOKEN_EXCHANGE_FAILED", message: `HubSpot token endpoint returned ${response.status}: ${text.slice(0, 500)}`, statusHint: 502 });
  }

  let parsed: z.infer<typeof HubSpotTokenResponseSchema>;
  try {
    parsed = HubSpotTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({ code: "OAUTH_TOKEN_RESPONSE_MALFORMED", message: cause instanceof Error ? cause.message : "malformed token response", statusHint: 502 });
  }

  return ok({
    refreshToken: parsed.refresh_token,
    accessToken: parsed.access_token,
    hubId: String(parsed.hub_id),
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 1800) * 1_000).toISOString(),
    scopes: parseHubSpotScopes(parsed, config.scopes),
  });
}


// ---------------------------------------------------------------------------
// Discord has NO OAuth token exchange: Discord user OAuth cannot read channel message history over
// REST, so the Discord connector is a bot-token API connector. It onboards by pasting a bot token via
// POST /connections/discord (see apps/api/.../connect-discord.ts), not the OAuth code flow. The prior
// exchangeDiscordCode helper was removed when Discord pivoted to the bot model.
// ---------------------------------------------------------------------------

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
    id_token: z.string().optional(),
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

function extractMicrosoftIdentityFromIdToken(
  idToken: string,
  clientId: string,
): { userId: string; displayName: string } | null {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    if (payload["aud"] !== clientId) return null;

    const oid = payload["oid"];
    const sub = payload["sub"];
    const userId =
      typeof oid === "string" && oid.length > 0
        ? oid
        : typeof sub === "string" && sub.length > 0
          ? sub
          : "";
    if (!userId) return null;

    const display =
      typeof payload["name"] === "string" && payload["name"].length > 0
        ? payload["name"]
        : typeof payload["preferred_username"] === "string" &&
            payload["preferred_username"].length > 0
          ? payload["preferred_username"]
          : typeof payload["email"] === "string" && payload["email"].length > 0
            ? payload["email"]
            : userId;

    return { userId, displayName: display };
  } catch {
    return null;
  }
}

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

  const scopes =
    typeof parsed.scope === "string" && parsed.scope.length > 0
      ? parsed.scope.split(/\s+/).filter(Boolean)
      : [...config.scopes];

  const idTokenIdentity = parsed.id_token
    ? extractMicrosoftIdentityFromIdToken(parsed.id_token, env.clientId)
    : null;
  if (idTokenIdentity) {
    return ok({
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token,
      userId: idTokenIdentity.userId,
      displayName: idTokenIdentity.displayName,
      expiresAt: new Date(
        Date.now() + (parsed.expires_in ?? 3600) * 1_000,
      ).toISOString(),
      scopes,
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
