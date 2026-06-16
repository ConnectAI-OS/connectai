/**
 * Console entry point.
 *
 * Boot order:
 *   1. Read GET /config at runtime (RuntimeConfigProvider), so auth mode is a
 *      runtime fact, not a VITE_* bake (ADR-5).
 *   2. Pick the auth provider by mode. The console is local-auth-first:
 *        - "local"  -> LocalAuthProvider (no Firebase SDK, ever).
 *        - "firebase" / "oidc" -> a clear "this console is for self-host (local
 *          auth)" message. We deliberately do NOT init Firebase here; a self-host
 *          console pointed at a cloud API is a misconfiguration we name, not paper
 *          over by pulling in the Firebase SDK.
 *   3. AuthBridge injects the credential getter + 401 hook into services/api.ts,
 *      then renders the router inside the shared MUI theme + the UiApiClient seam.
 *
 * No em dashes (CLAUDE.md).
 */

// Shared design tokens + web-font loading (CON-105): the CSS-var token set and
// the Google Fonts @import (Geist, Geist Mono, Newsreader) come from
// @connectai/ui, the same layer apps/web uses. Loaded FIRST so the :root vars
// and fonts exist before the console's own resets and the MUI theme read them.
// No Tailwind is pulled in: tokens.css is plain CSS variables + font @import.
import "@connectai/ui/styles/tokens.css";
import "./index.css";
// Shared app design-system layer (CON-104b/CON-105): the .query-* refined query
// surface classes (composer, suggestions, thread, turns) the Ask page (CON-104c)
// renders against. Loaded AFTER index.css so it reads the :root tokens, the same
// order apps/web uses. app-kit.css drops global resets and namespaces its classes
// (.query-*, .app .sidebar), so it does not fight the MUI baseline.
import "@connectai/ui/styles/app-kit.css";

import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";

import { createConnectAITheme, UiApiClientProvider } from "@connectai/ui";

import { router } from "@/App";
import { LocalAuthProvider } from "@/context/LocalAuthContext";
import { useAuth } from "@/context/AuthContext";
import { RuntimeConfigProvider } from "@/context/RuntimeConfigContext";
import type { RuntimeConfig } from "@/services/generated/api-types";
import { setAuthTokenGetter, setOnUnauthorized } from "@/services/api";
import { consoleUiClient } from "@/services/uiClient";

type AuthMode = RuntimeConfig["authMode"];

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error('Root element "#root" not found in index.html');
}

const theme = createConnectAITheme("light");

/**
 * AuthBridge: inject the AuthContext credential wiring into services/api.ts ONCE
 * at boot, then render the router. services/api.ts holds no module-global token; it
 * reads the always-current credential through the injected getter (local mode
 * returns null, so the __session cookie authorizes). On a 401 the hook sends the
 * operator to /login (no token to refresh in local mode).
 */
function AuthBridge() {
  const { getIdToken } = useAuth();

  useEffect(() => {
    setAuthTokenGetter(getIdToken);
    setOnUnauthorized(async () => {
      window.location.assign("/login");
    });
  }, [getIdToken]);

  return <RouterProvider router={router} />;
}

/**
 * NonLocalNotice: rendered when authMode is firebase/oidc. The console is a
 * self-host (local-auth) artifact; we state the mismatch plainly and never init
 * Firebase.
 */
function NonLocalNotice({ mode }: { mode: AuthMode }) {
  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 3,
      }}
    >
      <Paper sx={{ p: 4, maxWidth: 460 }} role="alert">
        <Typography variant="h2" sx={{ mb: 1 }}>
          Self-host console
        </Typography>
        <Typography color="text.secondary">
          This console is for a self-host instance (local auth). The connected API
          reports auth mode <code className="con-mono">{mode}</code>, which this
          console does not handle. Set{" "}
          <code className="con-mono">AUTH_MODE=local</code> on the API to use this
          console.
        </Typography>
      </Paper>
    </Box>
  );
}

// Pick the auth provider at runtime from GET /config. EXHAUSTIVE over the authMode
// union so a future reviewer sees every mode is handled and a new mode is a compile
// error, not a silent fall-through into Firebase.
function renderForMode(mode: AuthMode) {
  switch (mode) {
    case "local":
      return (
        <LocalAuthProvider>
          <UiApiClientProvider client={consoleUiClient}>
            <AuthBridge />
          </UiApiClientProvider>
        </LocalAuthProvider>
      );
    case "firebase":
    case "oidc":
      return <NonLocalNotice mode={mode} />;
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

function AuthRoot() {
  return (
    <RuntimeConfigProvider
      loading={<div className="con-loading">Loading ConnectAI Console</div>}
    >
      {(config) => renderForMode(config.authMode)}
    </RuntimeConfigProvider>
  );
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AuthRoot />
    </ThemeProvider>
  </StrictMode>,
);
