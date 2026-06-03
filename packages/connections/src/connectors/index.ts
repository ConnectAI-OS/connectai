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

export { hashParticipants } from "./privacy.js";

export {
  buildServerConnectors,
  assertSharedGoogleOAuthClient,
} from "./server-connectors.js";
export type { ServerConnectorsResult } from "./server-connectors.js";

export {
  normalizeGrantedScopes,
  refreshProbeToStatus,
} from "./connector-helpers.js";
