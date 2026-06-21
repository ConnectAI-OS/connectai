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
export { palette, shadows, statusColors, fontMono } from './theme/tokens';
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
  type UiAccessToken,
  type UiMintedAccessToken,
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
export {
  declineText,
  declineAction,
  hasConnectedSources,
  type DeclineReason,
  type DeclineAction,
} from './lib/declineText';
export { providerLabel, freshnessLabel } from './lib/freshness';
export { when, expiryNote } from './lib/format';
export {
  buildClientConfigs,
  CLIENT_REGISTRY,
  type ClientConfig,
  type ClientTemplate,
  type ClientTransport,
  type ClientInstallMethod,
} from './lib/clientRegistry';

// Presentational primitives
export { default as ViewSourceLink } from './primitives/ViewSourceLink';
export { default as ClarifyChips, type ClarifyOption } from './primitives/ClarifyChips';
export { default as CopyButton, type CopyButtonProps } from './primitives/CopyButton';
export { default as CodeSnippet, type CodeSnippetProps } from './primitives/CodeSnippet';
export { default as ProviderLogo, type ProviderLogoProps } from './primitives/ProviderLogo';

// Shared feature components
export { default as AnswerView } from './feature/AnswerView';
export {
  default as ConnectionHealth,
  healthPill,
  type ConnectionRow,
} from './feature/ConnectionHealth';
export { default as AccessTokensPanel, type AccessTokensPanelProps } from './feature/AccessTokensPanel';
