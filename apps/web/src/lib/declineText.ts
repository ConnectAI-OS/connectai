// Typed-decline copy + the decline CTA now live in the shared @connectai/ui package
// (S5 extraction; the capability-gap / service-unavailable cases + declineAction were
// ported in from main during the epic<-main merge). Re-exported here so the existing
// `@/lib/declineText` import sites in the SPA are untouched. No em dashes (CLAUDE.md).
export {
  declineText,
  declineAction,
  hasConnectedSources,
  type DeclineReason,
  type DeclineAction,
} from '@connectai/ui';
