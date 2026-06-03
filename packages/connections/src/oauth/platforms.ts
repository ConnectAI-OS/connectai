// Google-only OAuth provider config registry. Lifted-adapted from the Stafr email/oauth/
// platforms.ts. Adaptations:
//   - Outlook / Microsoft dropped entirely (out of scope).
//   - A `google-calendar` entry ADDED, sharing the SAME Google OAuth client
//     (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET) so a single Google consent can cover
//     Gmail + Calendar. It requests the minimum Calendar scope (calendar.readonly); event writes
//     are deliberately out of F4's scope to keep the restricted-scope review surface minimal.
//   - The Stafr `CredentialType` import coupling is dropped; the route layer decides the credential
//     type (GMAIL_OAUTH) from the provider, not this registry.
//
// Provider key type is 'gmail' | 'google-calendar'.

import { GMAIL_OMNICHANNEL_SCOPES } from "../gmail/scopes.js";

export type OAuthProvider = "gmail" | "google-calendar";

export type OAuthProviderConfig = {
  provider: OAuthProvider;
  authorizationUrl: string;
  tokenUrl: string;
  /** API base for read-only profile lookups (e.g. /users/me/profile). Reference only; the mailbox
   * is resolved from the OIDC id_token, not this endpoint. */
  profileUrl: string;
  /** API endpoint that accepts an RFC 822 message and sends it. */
  sendUrl: string;
  scopes: string[];
  clientIdEnv: string;
  clientSecretEnv: string;
  authorizationUrlEnv: string;
  tokenUrlEnv: string;
  profileUrlEnv?: string;
  sendUrlEnv?: string;
  authorizationParams?: Record<string, string>;
};

// Calendar (read-only) plus the OIDC `openid email` scopes so the same id_token email-claim
// resolution that Gmail uses works for a Calendar-only consent too.
const GOOGLE_CALENDAR_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

export const OAUTH_CONFIG: Record<OAuthProvider, OAuthProviderConfig> = {
  gmail: {
    provider: "gmail",
    // Google OAuth 2.0 with access_type=offline + prompt=consent so the consent screen always
    // returns a refresh_token (Google omits refresh_token on a second consent unless prompted).
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // Kept for reference; the connected mailbox is resolved via the OIDC id_token (openid email).
    profileUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    // RFC 822 base64url message goes here as { raw, threadId? }.
    sendUrl: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    scopes: [...GMAIL_OMNICHANNEL_SCOPES],
    clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
    authorizationUrlEnv: "GOOGLE_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "GOOGLE_OAUTH_TOKEN_URL",
    profileUrlEnv: "GMAIL_PROFILE_URL",
    sendUrlEnv: "GMAIL_SEND_URL",
    authorizationParams: {
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
    },
  },
  "google-calendar": {
    provider: "google-calendar",
    // Same Google OAuth client as Gmail; one consent can cover both surfaces.
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    profileUrl: "https://www.googleapis.com/oauth2/v3/userinfo",
    // Calendar has no Gmail-style RFC 822 send endpoint; F4 does not send through Calendar. The
    // field is required by the config shape, so point it at the events insert endpoint for shape
    // completeness (unused by F4).
    sendUrl: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    scopes: [...GOOGLE_CALENDAR_SCOPES],
    clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
    authorizationUrlEnv: "GOOGLE_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "GOOGLE_OAUTH_TOKEN_URL",
    profileUrlEnv: "GOOGLE_USERINFO_URL",
    authorizationParams: {
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
    },
  },
};

export function getOAuthConfig(provider: string): OAuthProviderConfig | null {
  return OAUTH_CONFIG[provider as OAuthProvider] ?? null;
}

export function isOAuthProvider(provider: string): provider is OAuthProvider {
  return provider in OAUTH_CONFIG;
}

export function getOAuthEnv(config: OAuthProviderConfig) {
  return {
    clientId: process.env[config.clientIdEnv] ?? null,
    clientSecret: process.env[config.clientSecretEnv] ?? null,
    authorizationUrl:
      process.env[config.authorizationUrlEnv] ?? config.authorizationUrl,
    tokenUrl: process.env[config.tokenUrlEnv] ?? config.tokenUrl,
    profileUrl:
      (config.profileUrlEnv ? process.env[config.profileUrlEnv] : undefined) ??
      config.profileUrl,
    sendUrl:
      (config.sendUrlEnv ? process.env[config.sendUrlEnv] : undefined) ??
      config.sendUrl,
  };
}
