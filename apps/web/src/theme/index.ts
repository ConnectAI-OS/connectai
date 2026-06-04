import { createTheme } from '@mui/material/styles';

import { palette, shadows, statusColors } from './tokens';

export type ConnectAIThemeMode = 'dark' | 'light';

export function createConnectAITheme(mode: ConnectAIThemeMode = 'light') {
  const colors = palette[mode];
  const isDark = mode === 'dark';

  return createTheme({
    cssVariables: true,
    palette: {
      mode,
      primary: {
        main: colors.accent,
        light: colors.accentHover,
        dark: colors.accentInk,
        contrastText: colors.bg,
      },
      secondary: {
        main: colors.gold,
        contrastText: isDark ? colors.bg : colors.fg,
      },
      background: {
        default: colors.bg,
        paper: colors.panel,
      },
      text: {
        primary: colors.fg,
        secondary: colors.fgMuted,
        disabled: colors.fgSubtle,
      },
      divider: colors.line,
      error: {
        main: statusColors.alert,
      },
      warning: {
        main: statusColors.warn,
      },
      success: {
        main: statusColors.ok,
      },
    },
    typography: {
      fontFamily: ['Geist', 'system-ui', '-apple-system', 'sans-serif'].join(', '),
      h1: {
        fontSize: '32px',
        fontWeight: 600,
        lineHeight: 1.08,
        letterSpacing: '0',
      },
      h2: {
        fontSize: '24px',
        fontWeight: 600,
        lineHeight: 1.16,
        letterSpacing: '0',
      },
      body1: {
        fontSize: '15px',
        fontWeight: 400,
        lineHeight: 1.55,
      },
      button: {
        textTransform: 'none',
        fontWeight: 600,
      },
    },
    shape: {
      borderRadius: 8,
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: colors.bg,
            color: colors.fg,
            WebkitFontSmoothing: 'antialiased',
            textRendering: 'optimizeLegibility',
          },
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            backgroundImage: 'none',
            backgroundColor: colors.panel,
            border: `1px solid ${colors.line}`,
            boxShadow: isDark ? shadows.darkPanel : shadows.lightPanel,
          },
        },
      },
    },
  });
}

const theme = createConnectAITheme();

export { palette, shadows };
export default theme;
