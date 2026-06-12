// Sovereign credential token-mint primitives (CON-32, Option E of the self-host credential plan).
//
// Unlike the per-user OAuth path (token-exchange.ts / refresh.ts), Option E uses admin-provisioned
// TENANT credentials that live entirely in the CUSTOMER's own cloud tenant. There is no ConnectAI-owned
// OAuth app and no per-user consent dance:
//
//   - Google Workspace: a service account the admin created in THEIR OWN GCP project, granted
//     domain-wide delegation (DWD). ConnectAI signs a JWT assertion with the SA private key and exchanges
//     it for an access token scoped to an impersonated mailbox (`sub` = the user being read). One SA key
//     mints tokens for any selected mailbox in the domain (mintGoogleImpersonatedToken).
//   - Microsoft 365: an app the admin registered in THEIR OWN Entra tenant with admin-consented
//     APPLICATION permissions. ConnectAI uses the client-credentials (app-only) grant to read across the
//     tenant; per-user targeting is done at the Graph path layer (/users/{id}), not the token layer
//     (mintMicrosoftAppOnlyToken).
//
// PRIVACY / SECRETS (database rules section 5): the SA private key and the M365 client secret are
// crown-jewel credentials. They are read from the vault by `cred_<id>` at the call site and passed in
// here transiently; this module never reads the vault, never persists, and never logs a credential or a
// minted token. A broad tenant credential widens blast radius, so see SOVEREIGN.md for the mandated
// least-scope + key-rotation guidance (database rules section 7).
//
// CRYPTO: the Google assertion is an RS256 JWT signed with node:crypto (no new dependency). The base64url
// encoding here is the JWT-standard unpadded variant.

import { createSign } from "node:crypto";
import { z } from "zod";
import { ok, err, type AppResult } from "@connectai/result";

// ---------------------------------------------------------------------------------------------------
// Credential schemas (the durable, vault-held shapes the connect flow writes and resolution reads)
// ---------------------------------------------------------------------------------------------------

// A Google service-account JSON key (the file the admin downloads from their GCP project and uploads).
// Only the fields the JWT-bearer flow needs are required; the rest of the key file is allowed through.
export const GoogleServiceAccountKeySchema = z
  .object({
    type: z.literal("service_account").optional(),
    client_email: z.string().min(1),
    private_key: z.string().min(1),
    // The SA key carries its own token endpoint; default to the public Google endpoint if absent.
    token_uri: z.string().url().optional(),
    project_id: z.string().optional(),
    private_key_id: z.string().optional(),
  })
  .passthrough();
export type GoogleServiceAccountKey = z.infer<typeof GoogleServiceAccountKeySchema>;

// The sovereign-Google credential as stored in the vault: the SA key plus the selected subjects
// (mailboxes to impersonate / ingest) and the DWD scopes the admin granted. `subjects` is the
// per-mailbox selection from the connect flow; one ProviderAccount is created per subject upstream.
export const SovereignGoogleCredentialSchema = z.object({
  kind: z.literal("google-service-account"),
  serviceAccountKey: GoogleServiceAccountKeySchema,
  subjects: z.array(z.string().min(1)).optional(),
  scopes: z.array(z.string().min(1)).optional(),
});
export type SovereignGoogleCredential = z.infer<typeof SovereignGoogleCredentialSchema>;

// The sovereign-Microsoft credential: the admin's tenant id + app registration (client id + secret) and
// the selected users to ingest. App-only client-credentials reads across the tenant; `userIds` is the
// connect-flow selection.
export const SovereignMicrosoftCredentialSchema = z.object({
  kind: z.literal("microsoft-365-app"),
  tenantId: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  userIds: z.array(z.string().min(1)).optional(),
});
export type SovereignMicrosoftCredential = z.infer<typeof SovereignMicrosoftCredentialSchema>;

// ---------------------------------------------------------------------------------------------------
// Google: service account + domain-wide delegation (impersonated token mint)
// ---------------------------------------------------------------------------------------------------

const DEFAULT_GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
// Skew the JWT issued-at slightly into the past so minor clock drift between us and Google does not
// reject a freshly minted assertion.
const JWT_CLOCK_SKEW_SECONDS = 30;
const JWT_LIFETIME_SECONDS = 3600;

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const GoogleTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

export type SovereignAccessToken = {
  accessToken: string;
  /** ISO timestamp when the access token expires. */
  expiresAt: string;
};

// Build + sign the RS256 JWT assertion for the JWT-bearer grant. `sub` is the impersonated mailbox: this
// is what makes one service-account key able to read any user in the domain under DWD. Returns the
// compact JWT string, or an error if the private key cannot sign (malformed key).
function buildGoogleAssertion(args: {
  clientEmail: string;
  privateKey: string;
  subject: string;
  scope: string;
  audience: string;
  nowSeconds: number;
}): AppResult<string> {
  const header = { alg: "RS256", typ: "JWT" };
  const iat = args.nowSeconds - JWT_CLOCK_SKEW_SECONDS;
  const claims = {
    iss: args.clientEmail,
    sub: args.subject,
    scope: args.scope,
    aud: args.audience,
    iat,
    exp: iat + JWT_LIFETIME_SECONDS,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(claims),
  )}`;
  try {
    const signature = createSign("RSA-SHA256")
      .update(signingInput)
      .sign(args.privateKey);
    return ok(`${signingInput}.${base64url(signature)}`);
  } catch (cause) {
    return err({
      code: "SOVEREIGN_GOOGLE_KEY_INVALID",
      message:
        cause instanceof Error
          ? `Service account private key could not sign the assertion: ${cause.message}`
          : "Service account private key could not sign the assertion.",
      statusHint: 400,
    });
  }
}

// Mint a Google access token impersonating `subject` via the service account's domain-wide delegation.
// `scopes` are the DWD scopes the admin granted (e.g. gmail.readonly, calendar.readonly). The returned
// token is short-lived (~1h); callers mint fresh per read rather than caching, mirroring the OAuth path.
export async function mintGoogleImpersonatedToken({
  serviceAccountKey,
  subject,
  scopes,
  nowSeconds,
  fetcher = fetch,
}: {
  serviceAccountKey: GoogleServiceAccountKey;
  subject: string;
  scopes: readonly string[];
  /** Override the JWT `iat` clock (seconds since epoch). Defaults to wall clock. For tests. */
  nowSeconds?: number;
  fetcher?: typeof fetch;
}): Promise<AppResult<SovereignAccessToken>> {
  if (!subject) {
    return err({
      code: "SOVEREIGN_GOOGLE_SUBJECT_MISSING",
      message: "An impersonation subject (the mailbox to read) is required.",
      statusHint: 400,
    });
  }
  if (scopes.length === 0) {
    return err({
      code: "SOVEREIGN_GOOGLE_SCOPES_MISSING",
      message: "At least one delegated scope is required to mint a token.",
      statusHint: 400,
    });
  }

  const audience = serviceAccountKey.token_uri ?? DEFAULT_GOOGLE_TOKEN_URI;
  const assertion = buildGoogleAssertion({
    clientEmail: serviceAccountKey.client_email,
    privateKey: serviceAccountKey.private_key,
    subject,
    scope: scopes.join(" "),
    audience,
    nowSeconds: nowSeconds ?? Math.floor(Date.now() / 1000),
  });
  if (!assertion.ok) return assertion;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: assertion.data,
  });

  let response: Response;
  try {
    response = await fetcher(audience, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (cause) {
    return err({
      code: "SOVEREIGN_GOOGLE_MINT_FAILED",
      message: cause instanceof Error ? cause.message : "token mint fetch failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    // A 4xx here is almost always a misconfiguration the admin must fix: DWD not granted for the
    // requested scopes, the subject is not in the domain, or the SA is disabled. Surface the provider
    // body (it carries Google's `error_description`) without the credential.
    const detail = await response.text().catch(() => "");
    return err({
      code: "SOVEREIGN_GOOGLE_MINT_REJECTED",
      message: `Google token endpoint returned HTTP ${response.status}. Check that domain-wide delegation is granted for the requested scopes and the subject is a valid domain user.`,
      statusHint: 502,
      details: detail.slice(0, 500) || undefined,
    });
  }

  let parsed: z.infer<typeof GoogleTokenResponseSchema>;
  try {
    parsed = GoogleTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "SOVEREIGN_GOOGLE_MINT_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Google token response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    expiresAt: new Date(
      (nowSeconds ? nowSeconds * 1000 : Date.now()) +
        (parsed.expires_in ?? JWT_LIFETIME_SECONDS) * 1000,
    ).toISOString(),
  });
}

// ---------------------------------------------------------------------------------------------------
// Microsoft 365: tenant app registration + admin consent (app-only client-credentials)
// ---------------------------------------------------------------------------------------------------

const MICROSOFT_LOGIN_BASE = "https://login.microsoftonline.com";
// App-only tokens use the `.default` static scope: it grants exactly the application permissions the
// admin already consented to on the app registration (no incremental consent at runtime).
const GRAPH_DEFAULT_SCOPE = "https://graph.microsoft.com/.default";

const MicrosoftTokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().int().positive().optional(),
    token_type: z.string().optional(),
  })
  .passthrough();

// Mint an app-only Microsoft Graph access token via the client-credentials grant against the customer's
// OWN tenant. The token authorizes the consented application permissions across the tenant; which user's
// data is read is decided at the Graph path layer (/users/{id}), not here.
export async function mintMicrosoftAppOnlyToken({
  tenantId,
  clientId,
  clientSecret,
  scope = GRAPH_DEFAULT_SCOPE,
  nowMs,
  fetcher = fetch,
}: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  /** Override the wall clock (ms since epoch) for expiry computation. For tests. */
  nowMs?: number;
  fetcher?: typeof fetch;
}): Promise<AppResult<SovereignAccessToken>> {
  if (!tenantId || !clientId || !clientSecret) {
    return err({
      code: "SOVEREIGN_MS_CONFIG_MISSING",
      message: "tenantId, clientId, and clientSecret are all required.",
      statusHint: 400,
    });
  }

  const tokenUrl =
    process.env["MICROSOFT_LOGIN_URL"] ??
    `${MICROSOFT_LOGIN_BASE}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope,
  });

  let response: Response;
  try {
    response = await fetcher(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (cause) {
    return err({
      code: "SOVEREIGN_MS_MINT_FAILED",
      message: cause instanceof Error ? cause.message : "token mint fetch failed",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    return err({
      code: "SOVEREIGN_MS_MINT_REJECTED",
      message: `Microsoft token endpoint returned HTTP ${response.status}. Check the tenant id, client id/secret, and that admin consent was granted for the application permissions.`,
      statusHint: 502,
      details: detail.slice(0, 500) || undefined,
    });
  }

  let parsed: z.infer<typeof MicrosoftTokenResponseSchema>;
  try {
    parsed = MicrosoftTokenResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "SOVEREIGN_MS_MINT_RESPONSE_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Microsoft token response",
      statusHint: 502,
    });
  }

  return ok({
    accessToken: parsed.access_token,
    expiresAt: new Date(
      (nowMs ?? Date.now()) + (parsed.expires_in ?? JWT_LIFETIME_SECONDS) * 1000,
    ).toISOString(),
  });
}

// ---------------------------------------------------------------------------------------------------
// User / mailbox enumeration (the connect flow lists candidates; the admin selects which to ingest)
// ---------------------------------------------------------------------------------------------------

export type DirectoryUser = { id: string; email: string; displayName?: string };

const GraphUsersResponseSchema = z
  .object({
    value: z.array(
      z
        .object({
          id: z.string().optional(),
          userPrincipalName: z.string().optional(),
          mail: z.string().nullish(),
          displayName: z.string().nullish(),
        })
        .passthrough(),
    ),
    "@odata.nextLink": z.string().optional(),
  })
  .passthrough();

// Enumerate the tenant's users via Graph app-only (`/users`). Used by the M365 connect flow to present
// the selectable mailbox list. Bounded by `limit`; a single page is usually enough for the UI to start.
export async function listMicrosoftTenantUsers({
  accessToken,
  limit = 200,
  graphBase = process.env["MICROSOFT_GRAPH_URL"] ?? "https://graph.microsoft.com/v1.0",
  fetcher = fetch,
}: {
  accessToken: string;
  limit?: number;
  graphBase?: string;
  fetcher?: typeof fetch;
}): Promise<AppResult<DirectoryUser[]>> {
  const url = `${graphBase}/users?$select=id,displayName,mail,userPrincipalName&$top=${Math.min(
    Math.max(limit, 1),
    999,
  )}`;
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
  } catch (cause) {
    return err({
      code: "SOVEREIGN_MS_USERS_FAILED",
      message: cause instanceof Error ? cause.message : "user enumeration fetch failed",
      statusHint: 502,
    });
  }
  if (!response.ok) {
    return err({
      code: "SOVEREIGN_MS_USERS_REJECTED",
      message: `Microsoft Graph /users returned HTTP ${response.status}.`,
      statusHint: 502,
    });
  }
  let parsed: z.infer<typeof GraphUsersResponseSchema>;
  try {
    parsed = GraphUsersResponseSchema.parse(await response.json());
  } catch (cause) {
    return err({
      code: "SOVEREIGN_MS_USERS_MALFORMED",
      message: cause instanceof Error ? cause.message : "malformed Graph /users response",
      statusHint: 502,
    });
  }
  const users: DirectoryUser[] = [];
  for (const raw of parsed.value) {
    const email = raw.mail ?? raw.userPrincipalName ?? "";
    const id = raw.id ?? raw.userPrincipalName ?? "";
    if (!id || !email) continue;
    users.push({
      id,
      email,
      ...(raw.displayName ? { displayName: raw.displayName } : {}),
    });
  }
  return ok(users);
}
