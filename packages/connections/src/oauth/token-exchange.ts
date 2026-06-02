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
import { ok, err, type AppResult } from "@cobrain/result";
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
