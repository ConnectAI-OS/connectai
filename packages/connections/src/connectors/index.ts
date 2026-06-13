// Connectors barrel: the F5 Connector implementations + the live factory.

export { GmailConnector } from "./gmail-connector.js";
export type {
  GmailConnectorDeps,
  GmailSendFn,
  GmailSynthesize,
  GmailParticipantsResolver,
} from "./gmail-connector.js";

export {
  CalendarConnector,
  GOOGLE_CALENDAR_CONNECTOR_SCOPES,
} from "./calendar-connector.js";
export type {
  CalendarConnectorDeps,
  CalendarReadRepository,
  CalendarSynthesize,
} from "./calendar-connector.js";

export {
  createCalendarTransport,
} from "./calendar/transport.js";
export type {
  CalendarTransport,
  CalendarTransportResponse,
} from "./calendar/transport.js";

export { GranolaConnector } from "./granola-connector.js";
export type {
  GranolaConnectorDeps,
  GranolaClient,
  GranolaNote,
  GranolaSynthesize,
} from "./granola-connector.js";

export { createGranolaTransport } from "./granola/transport.js";

export { SlackConnector } from "./slack-connector.js";
export type {
  SlackConnectorDeps,
  SlackClient,
  SlackThread,
  SlackSynthesize,
  SlackParticipantsResolver,
} from "./slack-connector.js";

export { createSlackTransport } from "./slack/transport.js";
export type { SlackTransportOptions } from "./slack/transport.js";

export { buildSlackConnector } from "./slack/server.js";
export type { BuildSlackConnectorResult } from "./slack/server.js";

export {
  CalendlyConnector,
  CALENDLY_CONNECTOR_SCOPES,
} from "./calendly-connector.js";
export type {
  CalendlyConnectorDeps,
  CalendlyClient,
  CalendlyScheduledEvent,
  CalendlyInvitee,
  CalendlySynthesize,
} from "./calendly-connector.js";

export { createCalendlyTransport } from "./calendly/transport.js";
export type { CalendlyTransportOptions } from "./calendly/transport.js";

export { buildCalendlyConnector } from "./calendly/server.js";
export type { BuildCalendlyConnectorResult } from "./calendly/server.js";

export { NotionConnector } from "./notion-connector.js";
export type {
  NotionConnectorDeps,
  NotionClient,
  NotionPage,
  NotionSynthesize,
  NotionParticipantsResolver,
} from "./notion-connector.js";

export { createNotionTransport, DEFAULT_NOTION_VERSION } from "./notion/transport.js";
export type { NotionTransportOptions } from "./notion/transport.js";

export { buildNotionConnector } from "./notion/server.js";
export type { BuildNotionConnectorResult } from "./notion/server.js";

export { LinearConnector } from "./linear-connector.js";
export type {
  LinearConnectorDeps,
  LinearClient,
  LinearIssue,
  LinearIssueContext,
  LinearSynthesize,
  LinearParticipantsResolver,
} from "./linear-connector.js";

export { createLinearTransport } from "./linear/transport.js";
export type { LinearTransportOptions } from "./linear/transport.js";

export { buildLinearConnector } from "./linear/server.js";
export type { BuildLinearConnectorResult } from "./linear/server.js";

export { GitHubConnector, GITHUB_REQUIRED_PERMISSIONS } from "./github-connector.js";
export type {
  GitHubClient,
  GitHubConnectorDeps,
  GitHubIssueItem,
  GitHubIssueItemSignals,
  GitHubIssueItemType,
  GitHubSynthesize,
} from "./github-connector.js";

export { createGitHubTransport } from "./github/transport.js";
export type { GitHubTransportOptions } from "./github/transport.js";

export {
  buildGitHubConnector,
  githubPlatformSecretName,
  validateGitHubInstallation,
} from "./github/server.js";
export type { BuildGitHubConnectorResult } from "./github/server.js";

export { IntercomConnector } from "./intercom-connector.js";
export type {
  IntercomConnectorDeps,
  IntercomClient,
  IntercomConversation,
  IntercomSynthesize,
  IntercomParticipantsResolver,
} from "./intercom-connector.js";

export { createIntercomTransport, DEFAULT_INTERCOM_VERSION } from "./intercom/transport.js";
export type { IntercomTransportOptions } from "./intercom/transport.js";

export { buildIntercomConnector } from "./intercom/server.js";
export type { BuildIntercomConnectorResult } from "./intercom/server.js";

export {
  QuickBooksOnlineConnector,
  QUICKBOOKS_ONLINE_ACCOUNTING_SCOPES,
} from "./quickbooks-online-connector.js";
export type {
  QuickBooksOnlineConnectorDeps,
  QuickBooksOnlineClient,
  QuickBooksOnlineTransaction,
  QuickBooksOnlineTransactionType,
  QuickBooksOnlineSynthesize,
} from "./quickbooks-online-connector.js";

export { createQuickBooksOnlineTransport } from "./quickbooks-online/transport.js";
export type { QuickBooksOnlineTransportOptions } from "./quickbooks-online/transport.js";

export { buildQuickBooksOnlineConnector } from "./quickbooks-online/server.js";
export type { BuildQuickBooksOnlineConnectorResult } from "./quickbooks-online/server.js";

export { JiraConnector, JIRA_DEFAULT_SCOPES } from "./jira-connector.js";
export type {
  JiraConnectorDeps,
  JiraClient,
  JiraIssue,
  JiraIssueFacts,
  JiraSynthesize,
  JiraParticipantsResolver,
} from "./jira-connector.js";

export { createJiraTransport } from "./jira/transport.js";
export type { JiraTransportOptions } from "./jira/transport.js";

export { buildJiraConnector } from "./jira/server.js";
export type { BuildJiraConnectorResult } from "./jira/server.js";

export { AttioConnector } from "./attio-connector.js";
export type {
  AttioConnectorDeps,
  AttioClient,
  AttioCrmRecord,
  AttioSynthesize,
  AttioTokenIntrospection,
} from "./attio-connector.js";

export { createAttioTransport } from "./attio/transport.js";
export type { AttioTransportOptions } from "./attio/transport.js";

export { buildAttioConnector } from "./attio/server.js";
export type { BuildAttioConnectorResult } from "./attio/server.js";

export {
  HubSpotConnector,
  HUBSPOT_CONNECTOR_ID,
  HUBSPOT_PROVIDER,
  HUBSPOT_CRM_RECORD_KIND,
  HUBSPOT_CRM_READ_SCOPES,
} from "./hubspot-connector.js";
export type {
  HubSpotConnectorDeps,
  HubSpotClient,
  HubSpotDeal,
  HubSpotDealSignal,
  HubSpotSynthesize,
} from "./hubspot-connector.js";

export { createHubSpotTransport } from "./hubspot/transport.js";
export type { HubSpotTransportOptions } from "./hubspot/transport.js";

export { buildHubSpotConnector } from "./hubspot/server.js";
export type { BuildHubSpotConnectorResult } from "./hubspot/server.js";

export {
  Microsoft365Connector,
  MICROSOFT_365_CONNECTOR_SCOPES,
} from "./microsoft-365-connector.js";
export type {
  Microsoft365Client,
  Microsoft365ConnectorDeps,
  Microsoft365Record,
  Microsoft365Synthesize,
} from "./microsoft-365-connector.js";

export { createMicrosoft365Transport } from "./microsoft-365/transport.js";
export type { Microsoft365AccessTokenProvider } from "./microsoft-365/transport.js";

export { buildMicrosoft365Connector } from "./microsoft-365/server.js";
export type { BuildMicrosoft365ConnectorResult } from "./microsoft-365/server.js";

export { PaperclipConnector } from "./paperclip-connector.js";
export type {
  PaperclipConnectorDeps,
  PaperclipClient,
  PaperclipTask,
  PaperclipSynthesize,
  PaperclipParticipantsResolver,
} from "./paperclip-connector.js";

export { createPaperclipTransport } from "./paperclip/transport.js";
export type { PaperclipTransportOptions } from "./paperclip/transport.js";

export { buildPaperclipConnector } from "./paperclip/server.js";
export type { BuildPaperclipConnectorResult } from "./paperclip/server.js";

export {
  DiscordConnector,
  DISCORD_CONNECTOR_SCOPES,
} from "./discord-connector.js";
export type {
  DiscordClient,
  DiscordConnectorDeps,
  DiscordSynthesize,
  DiscordThread,
} from "./discord-connector.js";

export { createDiscordTransport } from "./discord/transport.js";

export { buildDiscordConnector } from "./discord/server.js";
export type { BuildDiscordConnectorResult } from "./discord/server.js";

export { resolveLiveConnector } from "./resolve-live-connector.js";
export type {
  ResolvedLiveConnector,
  LiveConnectorSynthesizers,
  TextSynthesize,
} from "./resolve-live-connector.js";

export { hashParticipants, hashParticipant, matchesIdentity } from "./privacy.js";
export { buildParticipantRefs } from "./connector-helpers.js";
export type { ParticipantSourceMessage } from "./connector-helpers.js";

export {
  buildServerConnectors,
  assertSharedGoogleOAuthClient,
} from "./server-connectors.js";
export type { ServerConnectorsResult } from "./server-connectors.js";

export { buildGranolaConnector } from "./granola/server.js";
export type { BuildGranolaConnectorResult } from "./granola/server.js";

export { ZoomConnector, ZOOM_REQUIRED_SCOPES } from "./zoom-connector.js";
export type {
  ZoomConnectorDeps,
  ZoomClient,
  ZoomTranscript,
  ZoomSynthesize,
} from "./zoom-connector.js";

export { createZoomTransport } from "./zoom/transport.js";
export type {
  ZoomAccessTokenProvider,
} from "./zoom/transport.js";

export { buildZoomConnector } from "./zoom/server.js";
export type { BuildZoomConnectorResult } from "./zoom/server.js";

export { StripeConnector, STRIPE_REQUIRED_PERMISSIONS } from "./stripe-connector.js";
export type {
  StripeConnectorDeps,
  StripeClient,
  StripePaymentObject,
  StripePaymentSignals,
  StripeSynthesize,
} from "./stripe-connector.js";

export { createStripeTransport } from "./stripe/transport.js";
export type { StripeTransportOptions } from "./stripe/transport.js";

export { buildStripeConnector } from "./stripe/server.js";
export type { BuildStripeConnectorResult } from "./stripe/server.js";

export {
  normalizeGrantedScopes,
  refreshProbeToStatus,
} from "./connector-helpers.js";
