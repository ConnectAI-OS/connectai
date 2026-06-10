// OAuth provider config registry. Lifted-adapted from the Stafr email/oauth/
// platforms.ts. Adaptations:
//   - A `google-calendar` entry ADDED, sharing the SAME Google OAuth client
//     (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET) so a single Google consent can cover
//     Gmail + Calendar. It requests the minimum Calendar scope (calendar.readonly); event writes
//     are deliberately out of F4's scope to keep the restricted-scope review surface minimal.
//   - The Stafr `CredentialType` import coupling is dropped; the route layer decides the credential
//     type (GMAIL_OAUTH) from the provider, not this registry.
//
// Provider key type is 'gmail' | 'google-calendar' | 'slack' | 'notion' | 'calendly' | 'linear' | 'intercom' | 'quickbooks-online'.

import { GMAIL_OMNICHANNEL_SCOPES } from '../gmail/scopes.js';
import { ATTIO_REQUIRED_READ_SCOPES } from "../connectors/attio/scopes.js";
import { HUBSPOT_CRM_READ_SCOPES } from "../connectors/hubspot-connector.js";

export type OAuthProvider =
  | "gmail"
  | "google-calendar"
  | "slack"
  | "notion"
  | "calendly"
  | "linear"
  | "intercom"
  | "quickbooks-online"
  | "jira"
  | "zoom"
  | "stripe"
  | "attio"
  | "hubspot"
  | "github"
  | "microsoft-365";
export type GoogleOAuthProvider = Extract<OAuthProvider, "gmail" | "google-calendar">;

// Slack OAuth v2 bot scopes for the read-only chat.thread connector (SLACK_CONNECTOR.md section 3).
// users:read resolves user ids for the participant hash. chat:write is deferred (post-MVP send).
const SLACK_SCOPES = ['channels:history', 'channels:read', 'groups:history', 'users:read'] as const;

const CALENDLY_SCOPES = ["scheduled_events:read", "users:read"] as const;
const JIRA_SCOPES = [
  "offline_access",
  "read:application-role:jira",
  "read:user:jira",
  "read:avatar:jira",
  "read:issue-details:jira",
  "read:comment:jira",
  "read:comment.property:jira",
  "read:project:jira",
  "read:project-role:jira",
  "read:group:jira",
  "read:field.default-value:jira",
  "read:field.option:jira",
  "read:field:jira",
  "read:board-scope:jira-software",
  "read:sprint:jira-software",
  "read:epic:jira-software",
  "read:jql:jira",
] as const;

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
  // The separator used to join scopes into the authorize URL `scope` param. Google uses a space;
  // Slack OAuth v2 uses a comma. Defaults to a space when omitted.
  scopeSeparator?: string;
  // Some providers configure scopes only in their developer console and do not document a runtime
  // `scope` authorize parameter. Keep capabilities().scopes accurate while omitting that URL param.
  omitScopeParam?: boolean;
};

// Calendar (read-only) plus the OIDC `openid email` scopes so the same id_token email-claim
// resolution that Gmail uses works for a Calendar-only consent too.
const GOOGLE_CALENDAR_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;

const ZOOM_SCOPES = [
  "user:read:user",
  "cloud_recording:read:list_user_recordings",
  "cloud_recording:read:meeting_transcript",
] as const;

const MICROSOFT_365_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "User.Read",
  "Mail.Read",
  "Calendars.Read",
  "Files.Read.All",
  "Sites.Read.All",
  "Chat.Read",
  "ChannelMessage.Read.All",
] as const;

export const OAUTH_CONFIG: Record<OAuthProvider, OAuthProviderConfig> = {
  gmail: {
    provider: 'gmail',
    // Google OAuth 2.0 with access_type=offline + prompt=consent so the consent screen always
    // returns a refresh_token (Google omits refresh_token on a second consent unless prompted).
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    // Kept for reference; the connected mailbox is resolved via the OIDC id_token (openid email).
    profileUrl: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
    // RFC 822 base64url message goes here as { raw, threadId? }.
    sendUrl: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    scopes: [...GMAIL_OMNICHANNEL_SCOPES],
    clientIdEnv: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_OAUTH_CLIENT_SECRET',
    authorizationUrlEnv: 'GOOGLE_OAUTH_AUTHORIZATION_URL',
    tokenUrlEnv: 'GOOGLE_OAUTH_TOKEN_URL',
    profileUrlEnv: 'GMAIL_PROFILE_URL',
    sendUrlEnv: 'GMAIL_SEND_URL',
    authorizationParams: {
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    },
  },
  'google-calendar': {
    provider: 'google-calendar',
    // Same Google OAuth client as Gmail; one consent can cover both surfaces.
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    profileUrl: 'https://www.googleapis.com/oauth2/v3/userinfo',
    // Calendar has no Gmail-style RFC 822 send endpoint; F4 does not send through Calendar. The
    // field is required by the config shape, so point it at the events insert endpoint for shape
    // completeness (unused by F4).
    sendUrl: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    scopes: [...GOOGLE_CALENDAR_SCOPES],
    clientIdEnv: 'GOOGLE_OAUTH_CLIENT_ID',
    clientSecretEnv: 'GOOGLE_OAUTH_CLIENT_SECRET',
    authorizationUrlEnv: 'GOOGLE_OAUTH_AUTHORIZATION_URL',
    tokenUrlEnv: 'GOOGLE_OAUTH_TOKEN_URL',
    profileUrlEnv: 'GOOGLE_USERINFO_URL',
    authorizationParams: {
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    },
  },
  "microsoft-365": {
    provider: "microsoft-365",
    authorizationUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    profileUrl: "https://graph.microsoft.com/v1.0/me",
    sendUrl: "https://graph.microsoft.com/v1.0/me/sendMail",
    scopes: [...MICROSOFT_365_SCOPES],
    clientIdEnv: "MICROSOFT_CLIENT_ID",
    clientSecretEnv: "MICROSOFT_CLIENT_SECRET",
    authorizationUrlEnv: "MICROSOFT_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "MICROSOFT_OAUTH_TOKEN_URL",
    profileUrlEnv: "MICROSOFT_PROFILE_URL",
    sendUrlEnv: "MICROSOFT_SEND_URL",
    authorizationParams: {
      prompt: "select_account",
    },
  },
  slack: {
    provider: 'slack',
    authorizationUrl: 'https://slack.com/oauth/v2/authorize',
    tokenUrl: 'https://slack.com/api/oauth.v2.access',
    // Reference only: Slack onboarding resolves the team from the oauth.v2.access response, not a
    // profile lookup; the connector is read-only so there is no send endpoint (chat:write deferred).
    profileUrl: 'https://slack.com/api/auth.test',
    sendUrl: 'https://slack.com/api/chat.postMessage',
    scopes: [...SLACK_SCOPES],
    clientIdEnv: 'SLACK_CLIENT_ID',
    clientSecretEnv: 'SLACK_CLIENT_SECRET',
    authorizationUrlEnv: 'SLACK_OAUTH_AUTHORIZATION_URL',
    tokenUrlEnv: 'SLACK_OAUTH_TOKEN_URL',
    // Slack OAuth v2 expects comma-separated bot scopes in the `scope` param.
    scopeSeparator: ',',
  },
  notion: {
    provider: 'notion',
    authorizationUrl: 'https://api.notion.com/v1/oauth/authorize',
    tokenUrl: 'https://api.notion.com/v1/oauth/token',
    // Reference only: Notion resolves the workspace from the token response; read-only, no send.
    profileUrl: 'https://api.notion.com/v1/users/me',
    sendUrl: 'https://api.notion.com/v1/pages',
    // Notion has NO granular OAuth scopes; access is the integration capabilities + shared pages.
    scopes: [],
    clientIdEnv: 'NOTION_CLIENT_ID',
    clientSecretEnv: 'NOTION_CLIENT_SECRET',
    authorizationUrlEnv: 'NOTION_OAUTH_AUTHORIZATION_URL',
    tokenUrlEnv: 'NOTION_OAUTH_TOKEN_URL',
    // Notion authorize requires response_type=code and owner=user.
    authorizationParams: { response_type: 'code', owner: 'user' },
  },
  stripe: {
    provider: 'stripe',
    authorizationUrl: 'https://marketplace.stripe.com/oauth/v2/authorize',
    tokenUrl: 'https://api.stripe.com/v1/oauth/token',
    // Reference only: Stripe onboarding resolves the account from the token response.
    profileUrl: 'https://api.stripe.com/v1/account',
    sendUrl: 'https://api.stripe.com/v1/invoices',
    // Stripe Apps OAuth uses the install scope; object permissions live in the app manifest.
    scopes: ['stripe_apps'],
    clientIdEnv: 'STRIPE_CLIENT_ID',
    clientSecretEnv: 'STRIPE_CLIENT_SECRET',
    authorizationUrlEnv: 'STRIPE_OAUTH_AUTHORIZATION_URL',
    tokenUrlEnv: 'STRIPE_OAUTH_TOKEN_URL',
    profileUrlEnv: 'STRIPE_ACCOUNT_URL',
  },
  calendly: {
    provider: "calendly",
    authorizationUrl: "https://auth.calendly.com/oauth/authorize",
    tokenUrl: "https://auth.calendly.com/oauth/token",
    // Reference only: token exchange resolves the connected user via /users/me.
    profileUrl: "https://api.calendly.com/users/me",
    // Calendly is read-only in this connector. There is no send endpoint; keep the scheduled-events
    // endpoint here for config shape completeness.
    sendUrl: "https://api.calendly.com/scheduled_events",
    scopes: [...CALENDLY_SCOPES],
    clientIdEnv: "CALENDLY_CLIENT_ID",
    clientSecretEnv: "CALENDLY_CLIENT_SECRET",
    authorizationUrlEnv: "CALENDLY_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "CALENDLY_OAUTH_TOKEN_URL",
    profileUrlEnv: "CALENDLY_PROFILE_URL",
    authorizationParams: { response_type: "code" },
  },
  linear: {
    provider: "linear",
    authorizationUrl: "https://linear.app/oauth/authorize",
    tokenUrl: "https://api.linear.app/oauth/token",
    // Reference only: Linear resolves the organization from viewer.organization after token exchange.
    profileUrl: "https://api.linear.app/graphql",
    sendUrl: "https://api.linear.app/graphql",
    // Read-only issue.item connector. Linear's `read` scope is the default and always present, but
    // the authorize URL requires an explicit comma-separated scope parameter.
    scopes: ["read"],
    clientIdEnv: "LINEAR_CLIENT_ID",
    clientSecretEnv: "LINEAR_CLIENT_SECRET",
    authorizationUrlEnv: "LINEAR_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "LINEAR_OAUTH_TOKEN_URL",
    profileUrlEnv: "LINEAR_GRAPHQL_URL",
    // Linear expects comma-separated scopes.
    scopeSeparator: ",",
  },
  intercom: {
    provider: "intercom",
    authorizationUrl: "https://app.intercom.com/oauth",
    tokenUrl: "https://api.intercom.io/auth/eagle/token",
    profileUrl: "https://api.intercom.io/me",
    sendUrl: "https://api.intercom.io/conversations",
    scopes: ["read_conversations"],
    clientIdEnv: "INTERCOM_CLIENT_ID",
    clientSecretEnv: "INTERCOM_CLIENT_SECRET",
    authorizationUrlEnv: "INTERCOM_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "INTERCOM_OAUTH_TOKEN_URL",
    profileUrlEnv: "INTERCOM_ME_URL",
    omitScopeParam: true,
  },
  "quickbooks-online": {
    provider: "quickbooks-online",
    authorizationUrl: "https://appcenter.intuit.com/connect/oauth2",
    tokenUrl: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    profileUrl: "https://quickbooks.api.intuit.com/v3/company",
    sendUrl: "https://quickbooks.api.intuit.com/v3/company",
    scopes: ["com.intuit.quickbooks.accounting"],
    clientIdEnv: "INTUIT_CLIENT_ID",
    clientSecretEnv: "INTUIT_CLIENT_SECRET",
    authorizationUrlEnv: "QUICKBOOKS_ONLINE_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "QUICKBOOKS_ONLINE_OAUTH_TOKEN_URL",
    profileUrlEnv: "QUICKBOOKS_ONLINE_API_URL",
    authorizationParams: { response_type: "code" },
  },
  jira: {
    provider: "jira",
    authorizationUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    // Reference only: the callback resolves cloudId through accessible-resources.
    profileUrl: "https://api.atlassian.com/oauth/token/accessible-resources",
    sendUrl: "https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/issue",
    scopes: [...JIRA_SCOPES],
    clientIdEnv: "JIRA_CLIENT_ID",
    clientSecretEnv: "JIRA_CLIENT_SECRET",
    authorizationUrlEnv: "JIRA_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "JIRA_OAUTH_TOKEN_URL",
    profileUrlEnv: "JIRA_ACCESSIBLE_RESOURCES_URL",
    authorizationParams: {
      audience: "api.atlassian.com",
      prompt: "consent",
    },
  },
  zoom: {
    provider: "zoom",
    authorizationUrl: "https://zoom.us/oauth/authorize",
    tokenUrl: "https://zoom.us/oauth/token",
    profileUrl: "https://api.zoom.us/v2/users/me",
    // Zoom connector is read-only. The config shape requires this field, but no send endpoint is used.
    sendUrl: "https://api.zoom.us/v2/users/me",
    scopes: [...ZOOM_SCOPES],
    clientIdEnv: "ZOOM_CLIENT_ID",
    clientSecretEnv: "ZOOM_CLIENT_SECRET",
    authorizationUrlEnv: "ZOOM_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "ZOOM_OAUTH_TOKEN_URL",
    profileUrlEnv: "ZOOM_PROFILE_URL",
  },
  attio: {
    provider: "attio",
    authorizationUrl: "https://app.attio.com/authorize",
    tokenUrl: "https://app.attio.com/oauth/token",
    // Reference only: Attio token introspection validates the token and returns workspace metadata.
    profileUrl: "https://app.attio.com/oauth/introspect",
    sendUrl: "https://api.attio.com/v2/objects/deals/records",
    // Attio scopes are configured on the app in build.attio.com, not requested on the authorize URL.
    // Keep this empty so the generic authorize route omits the scope parameter.
    scopes: [],
    clientIdEnv: "ATTIO_CLIENT_ID",
    clientSecretEnv: "ATTIO_CLIENT_SECRET",
    authorizationUrlEnv: "ATTIO_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "ATTIO_OAUTH_TOKEN_URL",
    profileUrlEnv: "ATTIO_OAUTH_INTROSPECT_URL",
    // The required read scopes are still exported for connector capabilities and grant metadata.
    authorizationParams: {},
  },
  hubspot: {
    provider: "hubspot",
    authorizationUrl: "https://app.hubspot.com/oauth/authorize",
    tokenUrl: "https://api.hubapi.com/oauth/2026-03/token",
    // Reference only: HubSpot account identity comes from the token response hub_id.
    profileUrl: "https://api.hubapi.com/oauth/2026-03/token/introspect",
    // Read-only CRM connector. Kept for config shape completeness, unused for writes.
    sendUrl: "https://api.hubapi.com/crm/objects/2026-03/deals",
    scopes: [...HUBSPOT_CRM_READ_SCOPES],
    clientIdEnv: "HUBSPOT_CLIENT_ID",
    clientSecretEnv: "HUBSPOT_CLIENT_SECRET",
    authorizationUrlEnv: "HUBSPOT_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "HUBSPOT_OAUTH_TOKEN_URL",
    profileUrlEnv: "HUBSPOT_OAUTH_INTROSPECT_URL",
  },
  github: {
    provider: "github",
    authorizationUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    profileUrl: "https://api.github.com/user",
    sendUrl: "https://api.github.com",
    scopes: ["repo", "read:org"],
    clientIdEnv: "GITHUB_CLIENT_ID",
    clientSecretEnv: "GITHUB_CLIENT_SECRET",
    authorizationUrlEnv: "GITHUB_OAUTH_AUTHORIZATION_URL",
    tokenUrlEnv: "GITHUB_OAUTH_TOKEN_URL",
    profileUrlEnv: "GITHUB_USER_URL",
    scopeSeparator: " ",
  },
  // Discord is intentionally NOT an OAuth provider: Discord user OAuth cannot read channel message
  // history over REST, so the Discord connector is a bot-token API connector that onboards via
  // POST /connections/discord (see connect-discord.ts), not the OAuth authorize/callback flow.
};

export const ATTIO_OAUTH_REQUIRED_SCOPES = ATTIO_REQUIRED_READ_SCOPES;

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
    authorizationUrl: process.env[config.authorizationUrlEnv] ?? config.authorizationUrl,
    tokenUrl: process.env[config.tokenUrlEnv] ?? config.tokenUrl,
    profileUrl:
      (config.profileUrlEnv ? process.env[config.profileUrlEnv] : undefined) ?? config.profileUrl,
    sendUrl: (config.sendUrlEnv ? process.env[config.sendUrlEnv] : undefined) ?? config.sendUrl,
  };
}
