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
 *     the cookie. On boot we cannot read the httpOnly cookie from JS, so status
 *     starts `unauthenticated` and becomes `authenticated` on a successful login.
 *
 * No em dashes (CLAUDE.md).
 */

import {
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { User } from "firebase/auth";

import { localLogin, signout } from "@/services/generated/api-client";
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
  const [status, setStatus] = useState<AuthStatus>("unauthenticated");

  // No client-held token in local mode: the signed __session cookie is the
  // credential. Returning null keeps services/api.ts from attaching a Bearer,
  // so the cookie (credentials:'include') authorizes the request.
  const getIdToken = useCallback(async (): Promise<string | null> => null, []);

  const signIn = useCallback(
    async (loginEmail: string, password: string): Promise<void> => {
      // localLogin sets the __session cookie (credentials:'include' in api.ts).
      await localLogin({ email: loginEmail, password });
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
