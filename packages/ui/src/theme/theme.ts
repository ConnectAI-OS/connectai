/**
 * Shared MUI theme factory (@connectai/ui). Both frontends build the IDENTICAL
 * MUI theme from this one factory + the shared tokens, so the cloud SPA and the
 * self-host console render with one design system.
 *
 * No em dashes (CLAUDE.md).
 */
import { createTheme } from '@mui/material/styles';

import { palette, shadows, statusColors } from './tokens';

export type ConnectAIThemeMode = 'dark' | 'light';

// The Newsreader serif stack drives the editorial heading register (apps/web uses
// it for the big page/empty/onboarding titles). A literal here, not a `var(--...)`
// shim, so MUI typography resolves it identically in both apps and in jsdom tests
// where no app CSS-var layer is mounted. Matches `--font-serif` in tokens.css.
const fontSerif = "'Newsreader', Georgia, 'Times New Roman', serif";

export function createConnectAITheme(mode: ConnectAIThemeMode = 'light') {
  const colors = palette[mode];
  const isDark = mode === 'dark';
  // A faint accent wash for selected/active chrome, mirroring apps/web's
  // `--accent-wash` (the token has no literal in tokens.ts, so derive it from the
  // mode's accent at the same 8% / 16% alpha the CSS layer uses).
  const accentWash = isDark ? 'rgba(63, 155, 130, 0.16)' : 'rgba(37, 109, 90, 0.08)';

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
      // Editorial serif headings (Newsreader), matching apps/web's title register
      // (.onb h1 / .empty h3 / .conn-modal h3 are all serif weight 500). The
      // operator page titles flow through these variants via PageHeader.
      h1: {
        fontFamily: fontSerif,
        fontSize: '32px',
        fontWeight: 500,
        lineHeight: 1.06,
        letterSpacing: '-0.02em',
      },
      h2: {
        fontFamily: fontSerif,
        fontSize: '24px',
        fontWeight: 500,
        lineHeight: 1.12,
        letterSpacing: '-0.015em',
      },
      h3: {
        fontFamily: fontSerif,
        fontSize: '20px',
        fontWeight: 500,
        lineHeight: 1.2,
        letterSpacing: '-0.01em',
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
            // Cards read softer in the shared language (apps/web .insight/.answer
            // use radius-lg/xl); lift Paper above the 8px base shape.
            borderRadius: 12,
            boxShadow: isDark ? shadows.darkPanel : shadows.lightPanel,
          },
        },
      },
      // Buttons match apps/web's .btn family: radius-md, no caps, a press scale,
      // an inset highlight on the primary fill, and a quiet panel-sunken outlined
      // / ghost treatment. Motion uses the shared ease/duration.
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: {
            borderRadius: 8,
            fontWeight: 600,
            letterSpacing: '-0.01em',
            paddingTop: 8,
            paddingBottom: 8,
            paddingLeft: 15,
            paddingRight: 15,
            transition:
              'background-color 200ms cubic-bezier(0.23,1,0.32,1), border-color 200ms cubic-bezier(0.23,1,0.32,1), color 200ms cubic-bezier(0.23,1,0.32,1), transform 120ms cubic-bezier(0.23,1,0.32,1)',
            '&:active': { transform: 'scale(0.98)' },
          },
          containedPrimary: {
            color: '#ffffff',
            boxShadow:
              '0 1px 0 rgba(255, 255, 255, 0.18) inset, 0 1px 3px rgba(23, 32, 27, 0.18)',
            '&:hover': { backgroundColor: colors.accentHover, boxShadow:
              '0 1px 0 rgba(255, 255, 255, 0.18) inset, 0 1px 3px rgba(23, 32, 27, 0.18)' },
          },
          outlined: {
            backgroundColor: colors.panel,
            borderColor: colors.lineStrong,
            color: colors.fg,
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.06)',
            '&:hover': {
              backgroundColor: colors.panelSunken,
              borderColor: colors.lineStrong,
            },
          },
          text: {
            color: colors.fgMuted,
            '&:hover': { backgroundColor: colors.panelSunken, color: colors.fg },
          },
        },
      },
      // Inputs: shared radius + an accent focus ring (apps/web's editable/field
      // surfaces ring in accent), replacing MUI's default blue focus.
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            backgroundColor: colors.surface,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: colors.line },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: colors.lineStrong,
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: colors.accent,
              borderWidth: 1,
              boxShadow: `0 0 0 3px ${accentWash}`,
            },
          },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 600,
            borderColor: colors.lineStrong,
            color: colors.fgMuted,
            '&.Mui-selected': {
              backgroundColor: accentWash,
              color: colors.accentInk,
              '&:hover': { backgroundColor: accentWash },
            },
          },
        },
      },
    },
  });
}

/** The default light theme instance, the shared app default. */
export const defaultTheme = createConnectAITheme();
