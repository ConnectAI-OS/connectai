/**
 * LocalAuthProvider (self-host console): the AUTH_MODE=local auth provider.
 *
 * Adapted from apps/web's S1 LocalAuthContext, with the Firebase `User` type
 * dependency removed: the console publishes the console-local `AuthContextValue`
 * ({ email } user) and imports NO firebase module on any path.
 *
 * THE AUTH MODEL (local):
 *
 *   - login -> cookie. POST /auth/local/login (email + password) verifies the
 *     argon2id hash server-side and sets the signed httpOnly `__session` cookie.
 *     The SPA holds NO token: getIdToken() returns null, so no Bearer header is
 *     attached. services/api.ts sends `credentials:'include'`, so the cookie
 *     rides every request.
 *
 *   - no Firebase SDK. The session lives in the cookie; there is no id-token
 *     stream. On boot the httpOnly cookie is unreadable from JS, so we cannot
 *     synchronously know whether a session exists.
 *
 *   - session restore on reload. On mount we start `loading` and issue ONE
 *     lightweight authRequired GET (`credentials:'include'`): 200 -> the cookie is
 *     valid (authenticated); non-200 -> unauthenticated. A RAW fetch (not the
 *     generated client) keeps the global 401 re-auth hook from firing during the
 *     routine boot probe.
 *
 *   - cor-5 guard. The provider is mounted above the router and never unmounts on
 *     navigation, so an in-flight boot probe could clobber a fresher signIn/signOut
 *     decision. `authDecisionMade` gates the probe continuation so the probe only
 *     ever settles the INITIAL boot, never overwrites a newer decision.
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

import { localLogin, signout } from "@/services/generated/api-client";
import { apiBaseUrl } from "@/services/api";
import {
  AuthContext,
  type AuthContextValue,
  type AuthStatus,
} from "@/context/AuthContext";

export function LocalAuthProvider({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState<string | null>(null);
  // Start `loading`: the boot probe resolves the cookie-backed session before we
  // decide authenticated vs unauthenticated, so a valid session survives a reload.
  const [status, setStatus] = useState<AuthStatus>("loading");

  // cor-5: the boot probe may only resolve the INITIAL boot decision; it must
  // never overwrite a newer auth decision made by signIn/signOut.
  const authDecisionMade = useRef(false);

  // Boot probe: restore a cookie-backed session on reload via one cheap
  // authRequired GET. /connections is session-scoped, returns minimal non-PII
  // metadata, and 401s without a valid session. A raw fetch avoids tripping the
  // global 401 re-auth/redirect hook on the expected logged-out case.
  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBaseUrl}/connections`, {
      method: "GET",
      credentials: "include",
    })
      .then((res) => {
        if (cancelled || authDecisionMade.current) return;
        setStatus(res.ok ? "authenticated" : "unauthenticated");
      })
      .catch(() => {
        if (cancelled || authDecisionMade.current) return;
        setStatus("unauthenticated");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // No client-held token in local mode: the signed __session cookie is the
  // credential. Returning null keeps services/api.ts from attaching a Bearer.
  const getIdToken = useCallback(async (): Promise<string | null> => null, []);

  const signIn = useCallback(
    async (loginEmail: string, password: string): Promise<void> => {
      // localLogin sets the __session cookie (credentials:'include' in api.ts).
      await localLogin({ email: loginEmail, password });
      // Mark the decision BEFORE setStatus so a still-in-flight boot probe that
      // resolves later cannot clobber it (cor-5).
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
    authDecisionMade.current = true;
    setEmail(null);
    setStatus("unauthenticated");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: email ? { email } : null,
      status,
      getIdToken,
      signIn,
      signOut,
    }),
    [email, status, getIdToken, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
