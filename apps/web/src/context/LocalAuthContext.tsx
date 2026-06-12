/**
 * LocalAuthProvider: the self-host (AUTH_MODE=local) auth provider.
 *
 * This is the no-Firebase counterpart to AuthProvider. It publishes the SAME
 * AuthContextValue shape so every downstream consumer (useAuth, RequireAuth,
 * AppShell, services/api.ts) is identical regardless of mode. It is selected at
 * boot by main.tsx after reading GET /config; the Firebase SDK is never imported
 * on this path, so a self-host build needs no VITE_FIREBASE_* config.
 *
 * THE AUTH MODEL (local):
 *
 *   - login -> cookie. POST /auth/local/login (email + password) verifies the
 *     argon2id hash server-side and sets the signed httpOnly `__session` cookie.
 *     The SPA holds NO token: getIdToken() returns null, so no Bearer header is
 *     attached. services/api.ts already sends `credentials:'include'`, so the
 *     cookie rides every request. Reads (GET) are authorized by the cookie. The
 *     api CSRF gate still requires a Bearer on STATE-CHANGING routes; that is an
 *     intentional S1 boundary (a same-origin self-host SPA + the CSRF posture is
 *     hardened in a later stage), documented in the S1 plan.
 *
 *   - no Firebase SDK. There is no onIdTokenChanged stream; the session lives in
 *     the cookie. On boot we cannot read the httpOnly cookie from JS, so we cannot
 *     synchronously know whether a session exists.
 *
 *   - session restore on reload. Because the httpOnly `__session` cookie is
 *     unreadable from JS, a naive provider would start `unauthenticated` and bounce
 *     the user to /login on every refresh even though the cookie is still valid. So
 *     on mount we start `loading` and issue ONE lightweight authRequired GET (with
 *     `credentials:'include'` so the cookie rides along): 200 -> the cookie is
 *     valid, status becomes `authenticated`; 401 (or any non-200) -> `unauthenticated`.
 *     We use a RAW fetch (not the generated client) so the global 401 re-auth hook
 *     in services/api.ts does not fire and redirect during a routine boot probe.
 *     RequireAuth renders its spinner while status is `loading`.
 *
 * No em dashes (CLAUDE.md).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { User } from "firebase/auth";

import { localLogin, signout } from "@/services/generated/api-client";
import { apiBaseUrl } from "@/services/api";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/AuthContext";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";

// The reason these throw: in local mode the Firebase-only entry points are not
// reachable from the UI (LoginPage renders the password form, not the Google /
// signup buttons), but the shared AuthContextValue type still declares them.
function unsupported(name: string): never {
  throw new Error(`${name} is not available in self-host (AUTH_MODE=local) mode.`);
}

export function LocalAuthProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(null);
  // Start `loading`: the boot probe below resolves the cookie-backed session
  // before we decide authenticated vs unauthenticated, so a valid session
  // survives a page reload instead of bouncing to /login.
  const [status, setStatus] = useState<AuthStatus>("loading");

  // cor-5: the boot probe may only ever resolve the INITIAL boot decision; it
  // must never overwrite a newer auth decision made by signIn/signOut. The
  // provider is mounted above the router (main.tsx AuthRoot -> AuthBridge ->
  // RouterProvider), so it does NOT unmount on navigation: the unmount-only
  // `cancelled` guard is insufficient. Without this gate there is a race: status
  // starts `loading`, the probe fires before any cookie exists, the user logs in
  // (signIn -> authenticated -> navigate to /dashboard), then the stale probe
  // 401 resolves and clobbers status back to unauthenticated, bouncing the
  // just-logged-in user to /login. A stale 200 probe could symmetrically re-auth
  // after signOut. signIn/signOut set this ref; the probe's continuation bails if
  // a decision has already been made (status is no longer the boot `loading`).
  const authDecisionMade = useRef(false);

  // Boot probe (cor-4): restore a cookie-backed session on reload. The httpOnly
  // __session cookie is unreadable from JS, so we ask the server with one cheap
  // authRequired GET. /connections is session-scoped (SR-1), returns minimal
  // non-PII metadata, and 401s without a valid session, which is exactly the
  // signal we need. A raw fetch keeps the global 401 re-auth/redirect hook from
  // firing on the expected logged-out case.
  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBaseUrl}/connections`, {
      method: "GET",
      credentials: "include",
    })
      .then((res) => {
        // Bail if unmounted OR a newer auth decision (signIn/signOut) already
        // resolved the boot `loading` state: the probe only settles the initial
        // boot, never overwrites a fresher decision (cor-5).
        if (cancelled || authDecisionMade.current) return;
        setStatus(res.ok ? "authenticated" : "unauthenticated");
      })
      .catch(() => {
        // Network/transient failure: treat as no session rather than hanging on
        // the boot spinner. The user can re-login. Same gate: never clobber a
        // signIn/signOut decision (cor-5).
        if (cancelled || authDecisionMade.current) return;
        setStatus("unauthenticated");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // No client-held token in local mode: the signed __session cookie is the
  // credential. Returning null keeps services/api.ts from attaching a Bearer,
  // so the cookie (credentials:'include') authorizes the request.
  const getIdToken = useCallback(async (): Promise<string | null> => null, []);

  const signIn = useCallback(
    async (loginEmail: string, password: string): Promise<void> => {
      // localLogin sets the __session cookie (credentials:'include' in api.ts).
      await localLogin({ email: loginEmail, password });
      // Mark the auth decision BEFORE setStatus so a still-in-flight boot probe
      // that resolves later cannot clobber it (cor-5).
      authDecisionMade.current = true;
      setEmail(loginEmail);
      setStatus("authenticated");
    },
    [],
  );

  const signOut = useCallback(async (): Promise<void> => {
    try {
      await signout();
    } catch {
      // ignore: tear the local session down regardless.
    }
    // Mark the auth decision so a late boot-probe 200 cannot re-authenticate a
    // session the user just signed out of (cor-5).
    authDecisionMade.current = true;
    setEmail(null);
    setStatus("unauthenticated");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      // A minimal stand-in: AppShell reads only user?.email. There is no
      // Firebase User in local mode.
      user: (email ? ({ email } as User) : null),
      idToken: null,
      status,
      getIdToken,
      signIn,
      signInWithGoogle: () => unsupported("signInWithGoogle"),
      signUp: () => unsupported("signUp"),
      signUpWithGoogle: () => unsupported("signUpWithGoogle"),
      signOut,
    }),
    [email, status, getIdToken, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
