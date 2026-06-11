/**
 * @connectai/ui public surface.
 *
 * Shared, app-agnostic UI: design tokens + MUI theme factory, pure presentational
 * primitives, typed-decline + freshness helpers, and the injected-client
 * ConnectionHealth widget. NO import of either app's `@/` modules or generated
 * client: data-fetching components depend only on the injected `UiApiClient`.
 *
 * No em dashes (CLAUDE.md).
 */

// Theme / design tokens
export { palette, shadows, statusColors } from './theme/tokens';
export {
  createConnectAITheme,
  defaultTheme,
  type ConnectAIThemeMode,
} from './theme/theme';

// Injected API-client seam
export {
  UiApiClientProvider,
  useUiApiClient,
  type UiApiClient,
} from './client/UiApiClient';

// Shared structural types
export type {
  UiBreadcrumb,
  UiCitation,
  UiClarifyOption,
  UiPerSourceFreshness,
  UiFreshness,
  UiCoverage,
  UiQueryAnswer,
  UiDeclineReason,
  UiConnectionRow,
} from './types';

// Pure helpers
export { declineText, hasConnectedSources, type DeclineReason } from './lib/declineText';
export { providerLabel, freshnessLabel } from './lib/freshness';

// Presentational primitives
export { default as ViewSourceLink } from './primitives/ViewSourceLink';
export { default as ClarifyChips, type ClarifyOption } from './primitives/ClarifyChips';

// Shared feature components
export { default as AnswerView } from './feature/AnswerView';
export {
  default as ConnectionHealth,
  healthPill,
  type ConnectionRow,
} from './feature/ConnectionHealth';
