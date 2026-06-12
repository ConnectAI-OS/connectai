/**
 * LoginPage: the entry surface, styled to the Claude Design handoff editorial
 * card (.onb-card).
 *
 * Local dev: sign in to the Firebase Auth EMULATOR as the seeded owner. The
 * "Sign in as dev owner" button mints via the Firebase JS SDK; an email/password
 * form + Google sign-in are also available. On success the AuthContext
 * establishes the api session cookie and routes to the feed.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState, type FormEvent } from "react";
import { Link as RouterLink, Navigate, useNavigate } from "react-router-dom";
import TextField from "@mui/material/TextField";

import connectaiMark from "@/assets/connectai-mark.svg";
import { GoogleIcon } from "@/components/icons/GoogleIcon";
import { useAuth } from "@/context/AuthContext";
import { useAuthMode } from "@/context/RuntimeConfigContext";
import { firebaseAuthMessage } from "@/features/auth/authErrors";
import { apiBaseUrl } from "@/services/api";
import { createSession } from "@/services/generated/api-client";

/**
 * A post-login destination passed as ?returnTo=. Used by the MCP OAuth authorize
 * flow: an unauthenticated authorize request bounces here, and after sign-in we
 * send the browser back to complete the grant. SECURITY: only an absolute URL on
 * the API origin (where /mcp/oauth/authorize lives) is honored, so this can never
 * be an open redirect to an attacker site. Anything else falls back to /dashboard.
 */
function getValidReturnTo(): string | null {
  const raw = new URLSearchParams(window.location.search).get("returnTo");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.origin === new URL(apiBaseUrl).origin) return url.toString();
  } catch {
    // not an absolute URL; ignore
  }
  return null;
}

const DEV_OWNER_EMAIL =
  (import.meta.env.VITE_DEV_OWNER_EMAIL as string | undefined) ?? "fastpuma21@gmail.com";
const DEV_OWNER_PASSWORD =
  (import.meta.env.VITE_DEV_OWNER_PASSWORD as string | undefined) ?? "dev-owner-password";
const IS_EMULATOR = Boolean(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST);

const fullBtn = { width: "100%", justifyContent: "center" } as const;

export default function LoginPage() {
  const { status, signIn, signInWithGoogle, getIdToken } = useAuth();
  const authMode = useAuthMode();
  const navigate = useNavigate();

  const [email, setEmail] = useState(IS_EMULATOR ? DEV_OWNER_EMAIL : "");
  const [password, setPassword] = useState(IS_EMULATOR ? DEV_OWNER_PASSWORD : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // CON-9: when an already-authenticated bounce-back fails to establish the session
  // cookie, fall through to the sign-in form (with an error) instead of looping.
  const [establishError, setEstablishError] = useState(false);
  const returnTo = getValidReturnTo();

  // Already authenticated with a returnTo (the MCP OAuth connect-back): the SPA's
  // "authenticated" status is the Firebase/Bearer credential, which is DISTINCT from
  // the httpOnly __session cookie that GET /mcp/oauth/authorize requires. When the
  // SDK restores a persisted session on load, status flips to "authenticated" WITHOUT
  // establishing that cookie (establishSession only runs on an explicit sign-in). A
  // naive window.location.assign(returnTo) then returns to an authorize endpoint that
  // still sees no cookie, which redirects back here: a redirect death loop (CON-9). So
  // establish (refresh) the cookie BEFORE navigating back to the API origin. In local
  // mode getIdToken() is null and the cookie already backs the session, so createSession
  // is skipped (and would 404 anyway). On failure we surface the form rather than loop.
  useEffect(() => {
    if (status !== "authenticated" || !returnTo) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await getIdToken();
        if (token) await createSession({ idToken: token });
      } catch {
        if (!cancelled) {
          setEstablishError(true);
          setError("We could not establish your session. Please sign in again to continue.");
        }
        return;
      }
      if (!cancelled) window.location.assign(returnTo);
    })();
    return () => {
      cancelled = true;
    };
  }, [status, returnTo, getIdToken]);

  if (status === "authenticated") {
    if (!returnTo) return <Navigate to="/dashboard" replace />;
    // returnTo present: the effect establishes the cookie then navigates; render nothing
    // meanwhile. If it failed, fall through to the form so the user can re-authenticate.
    if (!establishError) return null;
  }

  // After a successful sign-in, go to returnTo (full navigation, it is on the API
  // origin) if present, else the dashboard.
  const afterSignIn = (): void => {
    if (returnTo) {
      window.location.assign(returnTo);
      return;
    }
    navigate("/dashboard", { replace: true });
  };

  const doSignIn = async (e: string, p: string) => {
    setError(null);
    setBusy(true);
    try {
      await signIn(e, p);
      afterSignIn();
    } catch (err) {
      const message = firebaseAuthMessage(err);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
      afterSignIn();
    } catch (err) {
      const message = firebaseAuthMessage(err);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSignIn(email, password);
  };

  // Self-host (AUTH_MODE=local): a password-only form that POSTs
  // /auth/local/login (via the LocalAuthProvider's signIn). No Firebase SDK, no
  // Google button, no public self-signup (first-admin provisioning is the S2
  // bootstrap path). doSignIn surfaces a generic error via the shared map.
  if (authMode === "local") {
    return (
      <div className="onb">
        <div className="onb-card">
          <div className="onb-brand">
            <img src={connectaiMark} alt="" />
            <span className="wm">
              Connect<b>AI</b>
            </span>
          </div>
          <h1>Sign in to your ConnectAI instance.</h1>
          <p className="lead">Self-hosted ConnectAI. Sign in with your administrator credentials.</p>

          {error ? (
            <div className="pending" role="alert" style={{ marginBottom: 16 }}>
              <span className="txt">{error}</span>
            </div>
          ) : null}

          <form
            onSubmit={handleSubmit}
            style={{ display: "flex", flexDirection: "column", gap: 16 }}
            data-testid="local-login-form"
          >
            <TextField
              label="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              fullWidth
              required
              size="small"
              inputProps={{ "aria-label": "Email" }}
            />
            <TextField
              label="Password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              fullWidth
              required
              size="small"
              inputProps={{ "aria-label": "Password" }}
            />
            <button className="btn btn-primary btn-lg" style={fullBtn} type="submit" disabled={busy}>
              {busy ? "Signing in..." : "Sign in"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-brand">
          <img src={connectaiMark} alt="" />
          <span className="wm">
            Connect<b>AI</b>
          </span>
        </div>
        <h1>
          Connect your tools, ask your company <em>anything.</em>
        </h1>
        <p className="lead">
          ConnectAI derives your company brain from the tools you already use. No setup project, no
          dashboards to assemble. Just connect, and ask.
        </p>

        {error ? (
          <div className="pending" role="alert" style={{ marginBottom: 16 }}>
            <span className="txt">{error}</span>
          </div>
        ) : null}

        <button className="btn btn-secondary btn-lg" style={fullBtn} disabled={busy} onClick={() => void handleGoogle()} type="button">
          <GoogleIcon />
          Continue with Google
        </button>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            margin: "18px 0",
            color: "var(--fg-subtle)",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
          }}
        >
          <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
          or
          <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <TextField
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            fullWidth
            required
            size="small"
            inputProps={{ "aria-label": "Email" }}
          />
          <TextField
            label="Password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            fullWidth
            required
            size="small"
            inputProps={{ "aria-label": "Password" }}
          />
          <button className="btn btn-primary btn-lg" style={fullBtn} type="submit" disabled={busy}>
            {busy ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <p className="muted" style={{ textAlign: "center", marginTop: 18, fontSize: 13 }}>
          Need an account?{" "}
          <RouterLink to="/signup" style={{ color: "var(--accent)", fontWeight: 600 }}>
            Sign up
          </RouterLink>
        </p>

        {IS_EMULATOR ? (
          <>
            <p className="mono" style={{ fontSize: 10.5, color: "var(--fg-subtle)", marginTop: 18 }}>
              Local development (Firebase Auth emulator)
            </p>
            <button
              className="btn btn-secondary"
              style={fullBtn}
              disabled={busy}
              onClick={() => void doSignIn(DEV_OWNER_EMAIL, DEV_OWNER_PASSWORD)}
              data-testid="dev-owner-signin"
              type="button"
            >
              Sign in as dev owner
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
