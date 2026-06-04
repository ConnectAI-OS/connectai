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
  type OAuthProvider,
} from "./platforms.js";

type GoogleOAuthProvider = Extract<OAuthProvider, "gmail" | "google-calendar">;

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
    const text = await response.text().catch(() => "");
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `Google token endpoint returned ${response.status}: ${text.slice(0, 500)}`,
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

function hubSpotRefreshErrorText(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const record = data as Record<string, unknown>;
  return [
    record["error"],
    record["error_description"],
    record["category"],
    record["status"],
    record["message"],
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
}

function isHubSpotReconnectRequiredRefreshError(status: number, data: unknown): boolean {
  if (![400, 401, 403].includes(status)) return false;
  const text = hubSpotRefreshErrorText(data);
  if (!text) return false;
  return (
    text.includes("invalid_grant") ||
    text.includes("bad_refresh_token") ||
    (text.includes("refresh token") &&
      (text.includes("invalid") || text.includes("expired") || text.includes("revoked")))
  );
}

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
    const data = await response.json().catch(() => null);
    if (isHubSpotReconnectRequiredRefreshError(response.status, data)) {
      return err({
        code: "HUBSPOT_REFRESH_RECONNECT_REQUIRED",
        message: "HubSpot refresh token is no longer valid; reconnect the account.",
        statusHint: 412,
      });
    }
    return err({
      code: "OAUTH_REFRESH_FAILED",
      message: `HubSpot token endpoint returned ${response.status}.`,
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
