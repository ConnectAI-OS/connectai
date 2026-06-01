import { createTheme } from "@mui/material/styles";
import { palette, shadows } from "./tokens";

/**
 * CoBrain MUI theme.
 *
 * Editorial light palette: ivory paper (background), ink (text), forest
 * (accent), ochre (alt accent). Tokens live in ./tokens.ts; this file derives
 * the MUI theme from them and re-exports the tokens for component convenience.
 */
const theme = createTheme({
  cssVariables: true,
  palette: {
    mode: "light",
    primary: {
      main: palette.accent.main,
      light: palette.accent.hover,
    },
    secondary: {
      main: palette.accentAlt.main,
    },
    background: {
      default: palette.bg.page,
      paper: palette.bg.surface,
    },
    text: {
      primary: palette.text.primary,
      secondary: palette.text.secondary,
      disabled: palette.text.tertiary,
    },
    error: {
      main: palette.status.alert,
    },
    warning: {
      main: palette.status.stalled,
    },
    success: {
      main: palette.status.active,
    },
    divider: palette.border.subtle,
  },
  typography: {
    fontFamily: ["Inter", "system-ui", "-apple-system", "sans-serif"].join(", "),
    h1: {
      fontSize: "clamp(42px, 5.5vw, 64px)",
      fontWeight: 700,
      lineHeight: 1.08,
      letterSpacing: "-0.02em",
    },
    h2: {
      fontSize: "clamp(28px, 3vw, 40px)",
      fontWeight: 700,
      lineHeight: 1.12,
      letterSpacing: "-0.015em",
    },
    body1: {
      fontSize: "15px",
      fontWeight: 400,
      lineHeight: 1.55,
    },
    button: {
      textTransform: "none",
      fontWeight: 500,
    },
  },
  shape: {
    borderRadius: 6,
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: palette.bg.page,
          color: palette.text.primary,
          WebkitFontSmoothing: "antialiased",
        },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          backgroundImage: "none",
          backgroundColor: palette.bg.surface,
          border: `1px solid ${palette.border.subtle}`,
          boxShadow: shadows.card,
        },
      },
    },
  },
});

// Re-export tokens for component convenience (import from "@/theme").
export { palette, shadows };
export default theme;
