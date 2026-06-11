// AnswerView now lives in the shared @connectai/ui package (S5 extraction). It is
// purely presentational (renders a QueryAnswer prop, no data fetching), so it is
// safe to share. Re-exported here so the existing `@/features/ask/AnswerView`
// import sites in the SPA are untouched. The generated QueryAnswer is
// structurally compatible with the package's UiQueryAnswer (a subset), so call
// sites keep full type safety. No em dashes (CLAUDE.md).
export { AnswerView as default } from '@connectai/ui';
