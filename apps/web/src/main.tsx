// Shared design tokens + web-font loading (CON-105): the CSS-var token set and
// the Google Fonts @import now live in @connectai/ui so apps/web and the
// self-host console share one source. Loaded FIRST so the :root vars exist
// before any consuming layer reads them.
import "@connectai/ui/styles/tokens.css";
// Tailwind (index.css) loads next so its preflight layer lands before MUI's
// CssBaseline mounts. This keeps the cascade order deterministic and avoids
// Tailwind preflight fighting MUI's baseline resets. The shared app-kit
// design-system layer loads after so it can read the tokens and own the authed
// surfaces (also promoted to @connectai/ui under CON-105).
import "./index.css";
import "@connectai/ui/styles/app-kit.css";

import { StrictMode, useEffect, useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import { ThemeModeProvider } from "@/context/ThemeModeContext";
import { router } from "@/App";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { LocalAuthProvider } from "@/context/LocalAuthContext";
import {
  RuntimeConfigValueProvider,
  fetchRuntimeConfig,
  RUNTIME_CONFIG_FALLBACK,
} from "@/context/RuntimeConfigContext";
import type { RuntimeConfig } from "@/services/generated/api-types";
import { setAuthTokenGetter, setOnUnauthorized } from "@/services/api";

type AuthMode = RuntimeConfig["authMode"];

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

/**
 * OidcPlaceholder: a minimal shell rendered when authMode="oidc".
 *
 * The OIDC verify path exists server-side, but the in-app OIDC sign-in flow is
 * deferred this stage (S1). We must NOT fall through to the Firebase AuthProvider
 * here: that would init the Firebase SDK and demand VITE_FIREBASE_* config an OIDC
 * deployment does not have. Instead we render a clear operator-facing message so
 * the misconfiguration (or the not-yet-built flow) is obvious, never silent.
 *
 * No em dashes (CLAUDE.md).
 */
function OidcPlaceholder() {
  return (
    <main
      className="route-loading"
      role="alert"
      style={{ maxWidth: "32rem", margin: "0 auto", padding: "2rem", textAlign: "center" }}
    >
      OIDC sign-in is configured but the in-app login flow is not available yet.
      Contact your operator.
    </main>
  );
}

// Pick the auth provider at runtime from GET /config. The switch is EXHAUSTIVE
// over the authMode union so a future reviewer sees every mode is handled:
//   - "firebase" (the cloud default): the UNCHANGED Firebase AuthProvider.
//   - "local" (self-host): LocalAuthProvider, which never imports the Firebase SDK.
//   - "oidc": an explicit placeholder shell (the in-app OIDC login flow is
//     deferred this stage). It deliberately does NOT init the Firebase SDK.
// firebase and local both publish the same AuthContextValue, so AuthBridge + the
// router are identical regardless of mode.
function renderForMode(mode: AuthMode) {
  switch (mode) {
    case "local":
      return (
        <LocalAuthProvider>
          <AuthBridge />
        </LocalAuthProvider>
      );
    case "oidc":
      return <OidcPlaceholder />;
    case "firebase":
      return (
        <AuthProvider>
          <AuthBridge />
        </AuthProvider>
      );
    default: {
      // Exhaustiveness guard: a new AuthMode that is not handled above is a
      // compile error here, not a silent fall-through into Firebase.
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

/**
 * AuthRoot: the live SPA tree below ThemeModeProvider.
 *
 * Boot model (revised for SSG hydration): the public routes (/, /blog, /docs) are
 * PRERENDERED to static HTML at build time (src/ssg) using the cloud default
 * RuntimeConfig (RUNTIME_CONFIG_FALLBACK). For hydration to match that markup, the
 * client's FIRST render must use the SAME config and the SAME route table, with NO
 * blocking "Loading ConnectAI" splash in front of it. So we render IMMEDIATELY
 * with the fallback config, then fetch GET /config and update once it resolves.
 *
 * Why this is safe for the authed app: the auth providers and the config provider
 * render NO DOM of their own; the matched route (a public page, or the guarded
 * group) produces identical markup regardless of which config/auth provider sits
 * above it. So swapping the config value (or, on self-host, the auth provider)
 * after /config resolves is a normal client re-render, never a hydration mismatch.
 * On the cloud (where the prerendered marketing site is served), /config returns
 * "firebase" and nothing remounts. The Firebase SDK is only ever initialized
 * lazily and makes no network call until a sign-in action, which never happens on
 * a public page. (This preserves the prior "fall back to firebase if /config
 * cannot be reached" behavior: the fallback is simply the initial state now.)
 *
 * No em dashes (CLAUDE.md).
 */
function AuthRoot() {
  const [config, setConfig] = useState<RuntimeConfig>(RUNTIME_CONFIG_FALLBACK);

  useEffect(() => {
    let cancelled = false;
    fetchRuntimeConfig().then((cfg) => {
      if (!cancelled) setConfig(cfg);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <RuntimeConfigValueProvider config={config}>
      {renderForMode(config.authMode)}
    </RuntimeConfigValueProvider>
  );
}

const app = (
  <StrictMode>
    <ThemeModeProvider>
      <AuthRoot />
    </ThemeModeProvider>
  </StrictMode>
);

// The prerender pass (scripts/prerender.mjs) stamps the served HTML with this flag
// on the matched PUBLIC routes. When present we hydrate the existing static
// markup; otherwise (authed routes, the dev server, an un-prerendered build) we
// mount fresh. Both paths render the SAME tree, so hydration matches.
const isPrerendered = rootElement.dataset.ssg === "true";

if (isPrerendered && rootElement.hasChildNodes()) {
  hydrateRoot(rootElement, app);
} else {
  createRoot(rootElement).render(app);
}
