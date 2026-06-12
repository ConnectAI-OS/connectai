/**
 * AuthContext (self-host console): the provider-agnostic auth context shape and
 * the `useAuth` hook.
 *
 * This is the no-Firebase counterpart of the cloud SPA's AuthContext. The console
 * is local-auth-first (ADR-1, ADR-3) and carries ZERO firebase dependency, so it
 * does NOT import `firebase/auth`'s `User` type the way apps/web does. Instead it
 * declares a minimal `ConsoleUser` ({ email }), which is all any console surface
 * reads. The single concrete provider is `LocalAuthProvider`.
 *
 * The context value is kept deliberately close to the web shape so the shared
 * `@connectai/ui` components and any future OIDC/Bearer provider slot in without a
 * downstream rewrite.
 *
 * No em dashes (CLAUDE.md).
 */

import { createContext, useContext } from "react";

export type AuthStatus = "loading" | "authenticated" | "unauthenticated";

/** Minimal user shape the console renders. No Firebase User in self-host. */
export interface ConsoleUser {
  email: string | null;
}

export interface AuthContextValue {
  user: ConsoleUser | null;
  status: AuthStatus;
  /**
   * Always-current credential getter (services/api.ts reads this). In local mode
   * the signed __session cookie is the credential, so this returns null and no
   * Bearer is attached; the getter exists so an OIDC/Bearer provider can supply a
   * token later without changing services/api.ts.
   */
  getIdToken: () => Promise<string | null>;
  /** Sign in with the operator email/password (POST /auth/local/login). */
  signIn: (email: string, password: string) => Promise<void>;
  /** Sign out of the api session. */
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an <AuthProvider>.");
  }
  return ctx;
}
