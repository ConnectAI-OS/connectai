/**
 * AuthContext: the SPA's Firebase auth provider and the single source of the
 * current credential.
 *
 * THE AUTH MODEL (the load-bearing M5a decision, do NOT deviate):
 *
 *   - fetch -> Bearer. EVERY api fetch (`services/api.ts`) attaches the current
 *     Firebase id token as `Authorization: Bearer <token>`. This is the SAME
 *     credential the CLI (`scripts/dev/{ask,approve}.ts`) sends. The api auth
 *     hook (`apps/api/src/middleware/auth.ts`) takes the Bearer header with
 *     precedence over the cookie. Because the api's own CSRF note forbids
 *     trusting the `__session` cookie on STATE-CHANGING routes until a CSRF
 *     defense lands, every mutating route (e.g. `/proposals/:id/decision`) MUST
 *     ride the Bearer header, never cookie-only.
 *
 *   - the ONE OAuth navigation -> cookie. `GET /oauth/:provider/authorize` is a
 *     top-level browser navigation (an anchor / window.location), NOT a fetch,
 *     so it cannot carry an `Authorization` header. For that one navigation the
 *     SPA relies on the httpOnly `__session` cookie. It is a GET (not
 *     state-changing in the CSRF sense), and the F4 callback re-verifies a
 *     signed state token, so this is safe. The cookie MUST exist first:
 *     `createSession({ idToken })` runs after sign-in and after SDK session
 *     restore so a refreshed browser session can still start OAuth.
 *
 * The id token is exposed via a getter (`getIdToken`) that `services/api.ts`
 * reads through an injected hook (NOT a module global), so a refreshed token is
 * always current. `onIdTokenChanged` keeps `idToken` in state fresh as the SDK
 * rotates it (emulator tokens expire ~1h).
 *
 * No em dashes (CLAUDE.md).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  type Auth,
  type User,
} from "firebase/auth";

import { createSession, createSignup, signout } from "@/services/generated/api-client";

type AuthStatus = "loading" | "authenticated" | "unauthenticated";

export interface AuthContextValue {
  user: User | null;
  idToken: string | null;
  status: AuthStatus;
  /** Always-current id token getter (services/api.ts reads this). */
  getIdToken: () => Promise<string | null>;
  /** Sign in with email/password (the seeded dev owner locally). */
  signIn: (email: string, password: string) => Promise<void>;
  /** Sign in with a Google popup (emulator picker locally, real Google in prod). */
  signInWithGoogle: () => Promise<void>;
  /** Create an account with email/password, provision a workspace, then sign in. */
  signUp: (email: string, password: string, workspaceName: string) => Promise<void>;
  /** Create an account via a Google popup, provision a workspace, then sign in. */
  signUpWithGoogle: (workspaceName?: string) => Promise<void>;
  /** Sign out of both the api session and Firebase. */
  signOut: () => Promise<void>;
}

// Exported so the self-host LocalAuthProvider (AUTH_MODE=local) can publish the
// SAME context shape without the Firebase SDK. Downstream (useAuth, RequireAuth,
// services/api.ts) keys only on AuthContextValue, so it is provider-agnostic.
export const AuthContext = createContext<AuthContextValue | null>(null);

// --- Firebase app init (module scope, once) --------------------------------
// Init from VITE_FIREBASE_*; connect the emulator when the host is set. In
// production the emulator host is unset, so the SDK talks to the real project
// (M7 is an env-only swap, no code change here).
function initFirebaseAuth(): Auth {
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as
    | string
    | undefined;
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const emulatorHost = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST as
    | string
    | undefined;

  let app: FirebaseApp;
  if (getApps().length) {
    app = getApps()[0]!;
  } else {
    app = initializeApp({
      apiKey: apiKey ?? "demo-emulator-key",
      projectId: projectId ?? "demo-cobrain",
      // The Identity Platform authDomain is irrelevant under the emulator;
      // a placeholder keeps the SDK happy without a real project.
      authDomain: `${projectId ?? "demo-cobrain"}.firebaseapp.com`,
    });
  }

  const auth = getAuth(app);
  if (emulatorHost) {
    // disableWarnings: the emulator banner is noise in the dev console; the
    // emulator path is intentional and documented.
    connectAuthEmulator(auth, `http://${emulatorHost}`, {
      disableWarnings: true,
    });
  }
  return auth;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // One Auth instance for the provider's lifetime.
  const authRef = useRef<Auth | null>(null);
  if (!authRef.current) {
    authRef.current = initFirebaseAuth();
  }
  const auth = authRef.current;

  const [user, setUser] = useState<User | null>(null);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");

  // onIdTokenChanged fires on sign-in, sign-out, SDK session restore, AND token
  // refresh, so the stored token always tracks the SDK's current credential.
  // The OAuth authorize route is a top-level navigation and cannot carry the
  // Bearer header, so refresh the API session cookie before marking the SPA
  // authenticated. Without this, a browser-restored Firebase session can fetch
  // app data but every /oauth/:provider/authorize link 401s.
  useEffect(() => {
    let cancelled = false;
    const unsub = onIdTokenChanged(auth, (nextUser) => {
      if (nextUser) {
        nextUser
          .getIdToken()
          .then(async (token) => {
            await createSession({ idToken: token });
            if (cancelled) return;
            setUser(nextUser);
            setIdToken(token);
            setStatus("authenticated");
          })
          .catch(() => {
            if (cancelled) return;
            setUser(null);
            setIdToken(null);
            setStatus("unauthenticated");
          });
      } else {
        setUser(null);
        setIdToken(null);
        setStatus("unauthenticated");
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [auth]);

  // Always-current token getter. Reads from the live SDK user (not stale state)
  // so a token rotated since the last render is still honored. services/api.ts
  // calls this on every request through the injected getter.
  const getIdToken = useCallback(async (): Promise<string | null> => {
    const current = auth.currentUser;
    if (!current) return null;
    try {
      return await current.getIdToken();
    } catch {
      return null;
    }
  }, [auth]);

  // Shared post-sign-in tail: mint the id token and establish the api session
  // cookie BEFORE marking authed (the cookie must exist for the one OAuth
  // navigation). The Bearer header (the primary credential) is wired in
  // services/api.ts. Used by both email/password and Google sign-in.
  const establishSession = useCallback(async (): Promise<void> => {
    const current = auth.currentUser;
    if (!current) {
      throw new Error("Sign-in succeeded but no current user is set.");
    }
    const token = await current.getIdToken();
    await createSession({ idToken: token });
    setIdToken(token);
    setUser(current);
    setStatus("authenticated");
  }, [auth]);

  // Provisioning tail: mint the current id token and call POST /auth/signup,
  // which idempotently creates the User + Workspace (OWNER) rows for a fresh
  // Firebase identity. This runs BEFORE establishSession so the User row exists
  // before the SPA hits any gated read. The endpoint does not set the cookie
  // (that stays establishSession). Used by both signup paths.
  const provision = useCallback(
    async (workspaceName?: string): Promise<void> => {
      const current = auth.currentUser;
      if (!current) {
        throw new Error("Sign-up succeeded but no current user is set.");
      }
      const token = await current.getIdToken();
      await createSignup({ idToken: token, workspaceName });
    },
    [auth],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<void> => {
      // Local (emulator): the seeded owner is created by seed-emulator-user.ts
      // with NO password, so a first sign-in attempt can fail with
      // auth/invalid-credential. Create-or-sign-in keeps the dev login a single
      // tap: try to create (idempotent if the password account already exists),
      // else fall back to sign-in. In production this is just signInWithPassword
      // (the create branch never triggers because the account exists with a
      // real password).
      const emulator = Boolean(
        import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST,
      );
      try {
        await signInWithEmailAndPassword(auth, email, password);
      } catch (signInErr) {
        if (!emulator) throw signInErr;
        try {
          await createUserWithEmailAndPassword(auth, email, password);
        } catch {
          // If create also fails (e.g. the email exists with a different
          // password), rethrow the ORIGINAL sign-in error for a clear message.
          throw signInErr;
        }
      }

      // Idempotent self-heal (NOT lazy provisioning of /auth/session): an identity
      // whose signup provision failed mid-flight has a Firebase account but no DB
      // User row, so it would 401 forever. provision() is idempotent: for an
      // existing user the route returns 200 immediately after the authSubjectId
      // findUnique (a cheap no-op); for a stranded identity it creates the missing
      // row. Run it BEFORE establishSession, symmetric with the signup paths.
      await provision();
      await establishSession();
    },
    [auth, provision, establishSession],
  );

  const signInWithGoogle = useCallback(async (): Promise<void> => {
    const provider = new GoogleAuthProvider();
    // select_account so the user can choose an account each time (emulator shows
    // its account picker; production shows the real Google chooser).
    provider.setCustomParameters({ prompt: "select_account" });
    await signInWithPopup(auth, provider);
    // Idempotent self-heal (see signIn): provision() is a no-op for an existing
    // user, and recreates a row stranded by a mid-signup failure, before the
    // session cookie is established.
    await provision();
    await establishSession();
  }, [auth, provision, establishSession]);

  const signUp = useCallback(
    async (
      email: string,
      password: string,
      workspaceName: string,
    ): Promise<void> => {
      await createUserWithEmailAndPassword(auth, email, password);
      await provision(workspaceName);
      await establishSession();
    },
    [auth, provision, establishSession],
  );

  const signUpWithGoogle = useCallback(
    async (workspaceName?: string): Promise<void> => {
      const provider = new GoogleAuthProvider();
      // select_account so the user can choose an account each time (mirrors
      // signInWithGoogle: emulator picker locally, real Google chooser in prod).
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
      await provision(workspaceName);
      await establishSession();
    },
    [auth, provision, establishSession],
  );

  const signOut = useCallback(async (): Promise<void> => {
    // Clear the api session cookie first (best-effort), then Firebase. Swallow a
    // signout 401/network error so a stuck session can always be torn down.
    try {
      await signout();
    } catch {
      // ignore: proceed to Firebase signOut regardless.
    }
    await firebaseSignOut(auth);
    setUser(null);
    setIdToken(null);
    setStatus("unauthenticated");
  }, [auth]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      idToken,
      status,
      getIdToken,
      signIn,
      signInWithGoogle,
      signUp,
      signUpWithGoogle,
      signOut,
    }),
    [
      user,
      idToken,
      status,
      getIdToken,
      signIn,
      signInWithGoogle,
      signUp,
      signUpWithGoogle,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an <AuthProvider>.");
  }
  return ctx;
}
