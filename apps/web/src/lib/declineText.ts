// Typed-decline copy now lives in the shared @connectai/ui package (S5
// extraction). Re-exported here so the existing `@/lib/declineText` import sites
// in the SPA are untouched. No em dashes (CLAUDE.md).
export { declineText, hasConnectedSources, type DeclineReason } from '@connectai/ui';
