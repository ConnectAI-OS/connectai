// OAuth surface barrel. Importers consume from this path so the domain stays swappable behind a
// single import. sendGmailMessage is exported here (ConnectAI has no dispatch-lockdown eslint rule
// yet); all sends should still funnel through the gmail/send.ts orchestration so a future action
// ledger has one call site.

export {
  OAUTH_CONFIG,
  getOAuthConfig,
  isOAuthProvider,
  getOAuthEnv,
} from "./platforms.js";
export type { OAuthProvider, GoogleOAuthProvider, OAuthProviderConfig } from "./platforms.js";

export {
  OAUTH_STATE_COOKIE,
  OAUTH_COOKIE_MAX_AGE_SECONDS,
  OAUTH_STATE_TTL_MS,
  createOAuthStatePayload,
  signOAuthState,
  verifyOAuthState,
  oauthStateCookieOptions,
} from "./state.js";
export type { OAuthStatePayload } from "./state.js";

export {
  exchangeGoogleCode,
  exchangeSlackCode,
  exchangeNotionCode,
  exchangeCalendlyCode,
  exchangeLinearCode,
  exchangeIntercomCode,
  exchangeQuickBooksOnlineCode,
  refreshQuickBooksOnlineAccessToken,
  exchangeJiraCode,
  exchangeZoomCode,
  exchangeStripeCode,
  exchangeAttioCode,
  exchangeHubSpotCode,
  exchangeGitHubCode,
  exchangeMicrosoft365Code,
} from "./token-exchange.js";
export type {
  GoogleTokenExchangeResult,
  SlackTokenExchangeResult,
  NotionTokenExchangeResult,
  CalendlyTokenExchangeResult,
  LinearTokenExchangeResult,
  IntercomTokenExchangeResult,
  QuickBooksOnlineTokenExchangeResult,
  QuickBooksOnlineAccessTokenRefresh,
  JiraTokenExchangeResult,
  ZoomTokenExchangeResult,
  StripeTokenExchangeResult,
  AttioTokenExchangeResult,
  HubSpotTokenExchangeResult,
  GitHubTokenExchangeResult,
  Microsoft365TokenExchangeResult,
} from "./token-exchange.js";

export { refreshGoogleAccessToken, refreshCalendlyAccessToken, refreshAtlassianAccessToken, refreshZoomAccessToken, mintZoomS2SAccessToken, refreshHubSpotAccessToken, refreshMicrosoftAccessToken } from "./refresh.js";
export type { GoogleAccessTokenRefresh, CalendlyAccessTokenRefresh, AtlassianAccessTokenRefresh, ZoomAccessTokenRefresh, ZoomS2SAccessToken, HubSpotAccessTokenRefresh, MicrosoftAccessTokenRefresh } from "./refresh.js";

export { revokeGoogleToken, revokeZoomToken, revokeHubSpotToken } from "./revoke.js";
export type { RevokeResult } from "./revoke.js";

export { buildRfc822Message, sendGmailMessage } from "./transport.js";
export type { GmailSendInput, GmailSendResult } from "./transport.js";

export { safeReturnTo } from "./safe-return-to.js";

export {
  GoogleServiceAccountKeySchema,
  SovereignGoogleCredentialSchema,
  SovereignMicrosoftCredentialSchema,
  mintGoogleImpersonatedToken,
  mintMicrosoftAppOnlyToken,
  listMicrosoftTenantUsers,
} from "./sovereign.js";
export type {
  GoogleServiceAccountKey,
  SovereignGoogleCredential,
  SovereignMicrosoftCredential,
  SovereignAccessToken,
  DirectoryUser,
} from "./sovereign.js";
