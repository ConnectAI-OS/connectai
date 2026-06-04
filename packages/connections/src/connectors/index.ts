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

export {
  normalizeGrantedScopes,
  refreshProbeToStatus,
} from "./connector-helpers.js";
