// Import Tailwind (index.css) FIRST so its preflight layer lands before MUI's
// CssBaseline mounts. This keeps the cascade order deterministic and avoids
// Tailwind preflight fighting MUI's baseline resets. The app-kit design-system
// layer loads after so it can read index.css tokens and own the authed surfaces.
import "./index.css";
import "./styles/app-kit.css";

import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";

import theme from "@/theme";
import { router } from "@/App";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { setAuthTokenGetter, setOnUnauthorized } from "@/services/api";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error('Root element "#root" not found in index.html');
}

/**
 * AuthBridge: injects the AuthContext credential wiring into services/api.ts
 * ONCE at boot, then renders the router. This is the "inject the getter +
 * re-auth from main.tsx" step: services/api.ts holds no module-global token, it
 * reads the always-current token through the injected getter (the AuthContext's
 * getIdToken). The 401 re-auth hook refreshes the token once; if refresh cannot
 * recover the session, redirect to /login (no loop: api.ts retries the request
 * exactly once after this hook runs).
 *
 * No em dashes (CLAUDE.md).
 */
function AuthBridge() {
  const { getIdToken } = useAuth();

  useEffect(() => {
    setAuthTokenGetter(getIdToken);
    setOnUnauthorized(async () => {
      // Best-effort refresh: getIdToken re-mints from the live SDK user, so the
      // single retry in api.ts picks up a rotated token. If there is no current
      // user (the session is truly gone), send the founder to login.
      const token = await getIdToken();
      if (!token) {
        window.location.assign("/login");
      }
    });
  }, [getIdToken]);

  return <RouterProvider router={router} />;
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AuthProvider>
        <AuthBridge />
      </AuthProvider>
    </ThemeProvider>
  </StrictMode>,
);
