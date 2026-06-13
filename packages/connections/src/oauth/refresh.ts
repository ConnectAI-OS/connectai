// OAuth refresh helpers. Google refreshes return a fresh access token + expiry while reusing the
// stored refresh token. Providers with rotating refresh tokens must overwrite the stored refresh
// token with the latest value returned by their token endpoint.

import { z } from "zod";
import { ok, err, type AppResult } from "@connectai/result";
import {
  getOAuthConfig,
  getOAuthEnv,
  type GoogleOAuthProvider,
} from "./platforms.js";

const GoogleRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type GoogleAccessTokenRefresh = {
  accessToken: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
};

export async function refreshGoogleAccessToken({
  provider = "gmail",
  refreshToken,
  fetcher = fetch,
}: {
  provider?: GoogleOAuthProvider;
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<GoogleAccessTokenRefresh>> {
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
    grant_type: "refresh_token",
    refresh_token: refreshToken,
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
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: cause instanceof Error ? cause.message : "refresh fetch failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `Google token endpoint returned ${response.status}.`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof GoogleRefreshResponseSchema>;
  try {
    parsed = GoogleRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed refresh response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 3600) * 1_000,
    ).toISOString(),
  });
}

const CalendlyRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type CalendlyAccessTokenRefresh = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  scopes: string[];
};

function parseCalendlyScopes(scope: string | undefined): string[] {
  return scope && scope.length > 0
    ? scope.split(/\s+/).map((s) => s.trim()).filter(Boolean)
    : [];
}

export async function refreshCalendlyAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<CalendlyAccessTokenRefresh>> {
  const config = getOAuthConfig("calendly");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for calendly",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "CALENDLY_CLIENT_ID / CALENDLY_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: env.clientId,
        client_secret: env.clientSecret,
      }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: cause instanceof Error ? cause.message : "Calendly refresh fetch failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `Calendly token endpoint returned ${response.status}.`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof CalendlyRefreshResponseSchema>;
  try {
    parsed = CalendlyRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Calendly refresh response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 7200) * 1_000,
    ).toISOString(),
    scopes: parseCalendlyScopes(parsed.scope),
  });
}

const AtlassianRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type AtlassianAccessTokenRefresh = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
};

export async function refreshAtlassianAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<AtlassianAccessTokenRefresh>> {
  const config = getOAuthConfig("jira");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for jira",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "JIRA_CLIENT_ID / JIRA_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        client_id: env.clientId,
        client_secret: env.clientSecret,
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
      message: `Jira OAuth refresh failed with HTTP ${response.status}.`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof AtlassianRefreshResponseSchema>;
  try {
    parsed = AtlassianRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed refresh response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 3600) * 1_000,
    ).toISOString(),
  });
}

export type ZoomAccessTokenRefresh = {
  accessToken: string;
  refreshToken?: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
};


const ZoomRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export async function refreshZoomAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<ZoomAccessTokenRefresh>> {
  const config = getOAuthConfig("zoom");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for zoom",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET not configured",
      statusHint: 500,
    });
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
      message: `Zoom token endpoint returned HTTP ${response.status}.`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof ZoomRefreshResponseSchema>;
  try {
    parsed = ZoomRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Zoom refresh response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 3600) * 1_000).toISOString(),
  });
}

// Mint a Zoom access token via the server-to-server `account_credentials` grant (CON-42 BYO-token).
// Unlike the user-OAuth `refresh_token` grant above, a server-to-server (S2S) OAuth app authenticates
// with the workspace's own accountId + clientId + clientSecret: the clientId:clientSecret pair is sent
// Basic-auth, and `account_id` is the body parameter. There is no refresh token: the caller re-mints a
// short-lived access token on demand (createZoomTransport's getAccessToken provider). The clientId /
// clientSecret here are the BYO credential's own values (vault-held), NOT the platform OAuth env app.
const ZoomS2SResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type ZoomS2SAccessToken = {
  accessToken: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
};

const ZOOM_OAUTH_TOKEN_URL = "https://zoom.us/oauth/token";

export async function mintZoomS2SAccessToken({
  accountId,
  clientId,
  clientSecret,
  fetcher = fetch,
}: {
  accountId: string;
  clientId: string;
  clientSecret: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<ZoomS2SAccessToken>> {
  const tokenUrl = process.env["ZOOM_OAUTH_TOKEN_URL"] ?? ZOOM_OAUTH_TOKEN_URL;
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  let response: Response;
  try {
    response = await fetcher(tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "account_credentials",
        account_id: accountId,
      }),
    });
  } catch (cause) {
    return err({
      code: "ZOOM_S2S_MINT_FAILED",
      message: cause instanceof Error ? cause.message : "Zoom S2S token mint failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    return err({
      code: "ZOOM_S2S_MINT_FAILED",
      message: `Zoom token endpoint returned HTTP ${response.status}.`,
      statusHint: response.status === 401 ? 401 : 502,
    });
  }

  let parsed: z.infer<typeof ZoomS2SResponseSchema>;
  try {
    parsed = ZoomS2SResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "ZOOM_S2S_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Zoom S2S response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 3600) * 1_000).toISOString(),
  });
}

// Refresh a Microsoft identity platform access token via the refresh_token grant against
// https://login.microsoftonline.com/common/oauth2/v2.0/token (the same `microsoft-365` token endpoint
// the exchange uses). Microsoft rotates the refresh token on every refresh, so the live factory must
// write the returned `refreshToken` back to the vault. `scope` is echoed back; the request re-sends the
// configured delegated scopes minus `offline_access` (the latter is implied by the grant).
const MicrosoftRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    scope: z.string().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type MicrosoftAccessTokenRefresh = {
  accessToken: string;
  refreshToken?: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
};

export async function refreshMicrosoftAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<MicrosoftAccessTokenRefresh>> {
  const config = getOAuthConfig("microsoft-365");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for microsoft-365",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  // Re-request the Graph delegated scopes. `offline_access` is implied by the refresh grant, and
  // OIDC identity scopes are only needed during the initial callback id_token exchange.
  const scope = config.scopes
    .filter((s) => !["offline_access", "openid", "profile", "email"].includes(s.toLowerCase()))
    .join(" ");

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: env.clientId,
    client_secret: env.clientSecret,
    ...(scope ? { scope } : {}),
  });

  let response: Response;
  try {
    response = await fetcher(env.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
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
      message: `Microsoft token endpoint returned HTTP ${response.status}.`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof MicrosoftRefreshResponseSchema>;
  try {
    parsed = MicrosoftRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Microsoft refresh response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    expiresAt: new Date(Date.now() + (parsed.expires_in ?? 3600) * 1_000).toISOString(),
  });
}

const HubSpotRefreshResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    hub_id: z.union([z.string(), z.number()]).optional(),
    token_type: z.string().optional(),
    scopes: z.array(z.string()).optional(),
    scope: z.string().optional(),
  })
  .passthrough();

export type HubSpotAccessTokenRefresh = {
  accessToken: string;
  expiresAt: string;
  refreshToken?: string;
  hubId?: string;
  scopes?: string[];
};

export async function refreshHubSpotAccessToken({
  refreshToken,
  fetcher = fetch,
}: {
  refreshToken: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<HubSpotAccessTokenRefresh>> {
  const config = getOAuthConfig("hubspot");
  if (!config) {
    return err({
      code: "CONFIG_MISSING",
      message: "OAuth provider config missing for hubspot",
      statusHint: 500,
    });
  }
  const env = getOAuthEnv(config);
  if (!env.clientId || !env.clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "HUBSPOT_CLIENT_ID / HUBSPOT_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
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
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: cause instanceof Error ? cause.message : "refresh fetch failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `HubSpot token endpoint returned ${response.status}: ${text.slice(0, 500)}`,
      statusHint: 502,
    });
  }

  let parsed: z.infer<typeof HubSpotRefreshResponseSchema>;
  try {
    parsed = HubSpotRefreshResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "OAUTH_REFRESH_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed refresh response",
      statusHint: 502,
    });
  }

  const scopes =
    Array.isArray(parsed.scopes) && parsed.scopes.length > 0
      ? parsed.scopes
      : typeof parsed.scope === "string" && parsed.scope.length > 0
        ? parsed.scope.split(/\s+/).filter(Boolean)
        : undefined;

  return ok({
    accessToken: parsed.access_token,
    expiresAt: new Date(
      Date.now() + (parsed.expires_in ?? 1800) * 1_000,
    ).toISOString(),
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    ...(parsed.hub_id !== undefined ? { hubId: String(parsed.hub_id) } : {}),
    ...(scopes ? { scopes } : {}),
  });
}
