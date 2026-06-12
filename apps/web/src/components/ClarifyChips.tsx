// ClarifyChips now lives in the shared @connectai/ui package (S5 extraction).
// Re-exported here (default + the ClarifyOption type) so the existing
// `@/components/ClarifyChips` import sites in the SPA are untouched. No em dashes
// (CLAUDE.md).
export { ClarifyChips as default, type ClarifyOption } from '@connectai/ui';
