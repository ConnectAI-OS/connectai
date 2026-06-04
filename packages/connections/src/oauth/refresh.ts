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
