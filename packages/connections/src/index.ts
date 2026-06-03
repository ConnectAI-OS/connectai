// @connectai/connections public surface. Framework-free Google OAuth + Gmail mechanics, plus the F5
// Connector implementations (GmailConnector / CalendarConnector) and the live connector factory. No
// Fastify / Next imports (the only framework coupling is a type-only @fastify/cookie import in
// oauth/state.ts for the cookie-options shape). The connectors/server-connectors.ts factory is
// node-only (it imports @connectai/vault + @connectai/database) but stays framework-free.

export * from "./oauth/index.js";
export * from "./gmail/index.js";
export * from "./connectors/index.js";
