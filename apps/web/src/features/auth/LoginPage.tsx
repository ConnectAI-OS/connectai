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

import { useState, type FormEvent } from "react";
import { Link as RouterLink, Navigate, useNavigate } from "react-router-dom";
import TextField from "@mui/material/TextField";

import connectaiMark from "@/assets/connectai-mark.svg";
import { GoogleIcon } from "@/components/icons/GoogleIcon";
import { useAuth } from "@/context/AuthContext";
import { firebaseAuthMessage } from "@/features/auth/authErrors";

const DEV_OWNER_EMAIL =
  (import.meta.env.VITE_DEV_OWNER_EMAIL as string | undefined) ?? "fastpuma21@gmail.com";
const DEV_OWNER_PASSWORD =
  (import.meta.env.VITE_DEV_OWNER_PASSWORD as string | undefined) ?? "dev-owner-password";
const IS_EMULATOR = Boolean(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST);

const fullBtn = { width: "100%", justifyContent: "center" } as const;

export default function LoginPage() {
  const { status, signIn, signInWithGoogle } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState(IS_EMULATOR ? DEV_OWNER_EMAIL : "");
  const [password, setPassword] = useState(IS_EMULATOR ? DEV_OWNER_PASSWORD : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === "authenticated") {
    return <Navigate to="/dashboard" replace />;
  }

  const doSignIn = async (e: string, p: string) => {
    setError(null);
    setBusy(true);
    try {
      await signIn(e, p);
      navigate("/dashboard", { replace: true });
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
      navigate("/dashboard", { replace: true });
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
