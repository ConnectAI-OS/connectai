/**
 * ThemeModeContext: the app-wide light/dark toggle.
 *
 * Light is the default. The chosen mode is persisted to localStorage and drives
 * BOTH theming layers in lockstep:
 *   - the `data-theme` attribute on <html>, which flips the CSS custom
 *     properties in index.css (and thus every var()-based surface), and
 *   - the MUI theme, rebuilt per mode via createConnectAITheme so MUI
 *     components re-theme too.
 *
 * A pre-paint inline script in index.html sets `data-theme` from the same
 * localStorage key so there is no first-paint flash; this provider then keeps it
 * in sync.
 *
 * No em dashes (CLAUDE.md).
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";

import { createConnectAITheme, type ConnectAIThemeMode } from "@connectai/ui";

export const THEME_STORAGE_KEY = "connectai-theme";

type ThemeModeContextValue = {
  mode: ConnectAIThemeMode;
  setMode: (mode: ConnectAIThemeMode) => void;
  toggleMode: () => void;
};

const ThemeModeContext = createContext<ThemeModeContextValue | null>(null);

export function readStoredMode(): ConnectAIThemeMode {
  if (typeof window === "undefined") return "light";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "dark" || stored === "light" ? stored : "light";
  } catch {
    return "light";
  }
}

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ConnectAIThemeMode>(readStoredMode);

  useEffect(() => {
    document.documentElement.dataset.theme = mode;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // localStorage can throw in private-mode / storage-disabled contexts; the
      // in-memory mode + data-theme still apply for the session.
    }
  }, [mode]);

  const theme = useMemo(() => createConnectAITheme(mode), [mode]);

  const value = useMemo<ThemeModeContextValue>(
    () => ({
      mode,
      setMode,
      toggleMode: () => setMode((current) => (current === "dark" ? "light" : "dark")),
    }),
    [mode],
  );

  return (
    <ThemeModeContext.Provider value={value}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ThemeModeContext.Provider>
  );
}

export function useThemeMode(): ThemeModeContextValue {
  const ctx = useContext(ThemeModeContext);
  if (!ctx) {
    throw new Error("useThemeMode must be used within a ThemeModeProvider");
  }
  return ctx;
}
