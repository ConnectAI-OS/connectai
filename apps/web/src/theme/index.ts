// The cloud SPA's theme entry point. The theme + tokens now live in the shared
// @connectai/ui package (S5 extraction, ADR-2), so the cloud SPA and the
// self-host console render with one design system. This file re-exports them so
// the many `@/theme` import sites in the SPA are untouched. No em dashes
// (CLAUDE.md).
import { defaultTheme } from '@connectai/ui';

export {
  createConnectAITheme,
  palette,
  shadows,
  type ConnectAIThemeMode,
} from '@connectai/ui';

const theme = defaultTheme;

export default theme;
