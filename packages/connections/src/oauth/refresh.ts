// Refresh a Google OAuth access token via the RFC 6749 refresh_token grant. Lifted-adapted from the
// Stafr email/oauth/refresh.ts (`refreshGmailAccessToken`, renamed `refreshGoogleAccessToken` and
// parameterized by provider). Google rotates refresh tokens effectively never (only on re-consent),
// so callers re-use the stored refresh token for the credential's lifetime; the function surfaces a
// fresh access token + expiry only. The Microsoft rotation path is dropped.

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
