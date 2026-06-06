// Best-effort Google OAuth token revoke (M8-3 disconnect). POSTs the refresh
// token to Google's RFC 7009 revocation endpoint so a disconnect actively tells
// Google to invalidate the grant (not just drop our local copy). Revoking a
// refresh token also invalidates the access tokens derived from it.
//
// BEST-EFFORT (degrade honestly): revocation is NOT a precondition for a
// successful disconnect. The mandatory privacy step is dropping the vault
// credential (the caller does that regardless); the network revoke is a courtesy
// to Google. A failed / unreachable revoke returns an AppError the caller logs
// (code + status only, never the token) and proceeds. Google returns 200 on a
// successful revoke and 400 on an already-invalid / unknown token (which is also
// "effectively revoked" from our perspective), so the caller treats both as
// terminal-OK and only a transport failure as a soft warning.
//
// PRIVACY: the token is sent in the request body only; it is NEVER logged. The
// AppError carries a status + a generic message, never the token.
//
// No em dashes (CLAUDE.md).

import { ok, err, type AppResult } from "@connectai/result";
import { getOAuthConfig, getOAuthEnv } from "./platforms.js";

const GOOGLE_REVOKE_URL =
  process.env["GOOGLE_OAUTH_REVOKE_URL"] ?? "https://oauth2.googleapis.com/revoke";

export interface RevokeResult {
  /** True when Google acknowledged the revoke (200) or reported the token already invalid (400). */
  readonly acknowledged: boolean;
  readonly httpStatus: number;
}

/**
 * Best-effort revoke a Google OAuth token (the refresh token). Never throws;
 * returns an AppResult so the caller can log a soft warning and proceed. The
 * token is never logged.
 */
export async function revokeGoogleToken({
  token,
  fetcher = fetch,
}: {
  token: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<RevokeResult>> {
  if (!token) {
    // Nothing to revoke (no credential / no refresh token). Treat as a no-op
    // success so the caller's disconnect is not blocked.
    return ok({ acknowledged: false, httpStatus: 0 });
  }

  let response: Response;
  try {
    response = await fetcher(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_REVOKE_UNREACHABLE",
      message: cause instanceof Error ? cause.message : "revoke fetch failed",
      statusHint: 502,
    });
  }

  // 200 = revoked; 400 = token already invalid / unknown (also fine for us).
  if (response.ok || response.status === 400) {
    return ok({ acknowledged: true, httpStatus: response.status });
  }
  return err({
    code: "OAUTH_REVOKE_FAILED",
    message: `Google revoke endpoint returned ${response.status}`,
    statusHint: 502,
  });
}

const ZOOM_REVOKE_URL =
  process.env["ZOOM_OAUTH_REVOKE_URL"] ?? "https://zoom.us/oauth/revoke";

export async function revokeZoomToken({
  token,
  fetcher = fetch,
}: {
  token: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<RevokeResult>> {
  if (!token) return ok({ acknowledged: false, httpStatus: 0 });

  const clientId = process.env["ZOOM_CLIENT_ID"];
  const clientSecret = process.env["ZOOM_CLIENT_SECRET"];
  if (!clientId || !clientSecret) {
    return err({
      code: "CONFIG_MISSING",
      message: "ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET not configured",
      statusHint: 500,
    });
  }
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  let response: Response;
  try {
    response = await fetcher(ZOOM_REVOKE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({ token }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_REVOKE_UNREACHABLE",
      message: cause instanceof Error ? cause.message : "revoke fetch failed",
      statusHint: 502,
    });
  }

  if (response.ok || response.status === 400) {
    return ok({ acknowledged: true, httpStatus: response.status });
  }
  return err({
    code: "OAUTH_REVOKE_FAILED",
    message: `Zoom revoke endpoint returned ${response.status}`,
    statusHint: 502,
  });
}

export async function revokeHubSpotToken({
  token,
  fetcher = fetch,
}: {
  token: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<RevokeResult>> {
  if (!token) return ok({ acknowledged: false, httpStatus: 0 });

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
  const revokeUrl =
    process.env["HUBSPOT_OAUTH_REVOKE_URL"] ??
    env.tokenUrl.replace(/\/token$/, "/token/revoke");

  let response: Response;
  try {
    response = await fetcher(revokeUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.clientId,
        client_secret: env.clientSecret,
        token,
        token_type_hint: "refresh_token",
      }),
    });
  } catch (cause) {
    return err({
      code: "OAUTH_REVOKE_UNREACHABLE",
      message: cause instanceof Error ? cause.message : "revoke fetch failed",
      statusHint: 502,
    });
  }

  if (response.ok || response.status === 400) {
    return ok({ acknowledged: true, httpStatus: response.status });
  }
  return err({
    code: "OAUTH_REVOKE_FAILED",
    message: `HubSpot revoke endpoint returned ${response.status}`,
    statusHint: 502,
  });
}
