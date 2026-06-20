/**
 * SignupPage: the create-account surface, styled to the Claude Design handoff
 * editorial card (.onb-card).
 *
 * A brand-new identity creates an account (email/password or Google), which
 * provisions a User + Workspace (OWNER) via POST /auth/signup, establishes the
 * api session cookie, and lands straight on /connections (connecting a tool is
 * how the brain gets seeded).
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
import { ApiError } from "@/services/api";

function signupErrorMessage(err: unknown): string | null {
  if (err instanceof ApiError) return err.message;
  return firebaseAuthMessage(err);
}

const fullBtn = { width: "100%", justifyContent: "center" } as const;

export default function SignupPage() {
  const { status, signUp, signUpWithGoogle } = useAuth();
  const navigate = useNavigate();

  // A freshly-provisioned account always lands on /connections (connecting a tool
  // seeds the brain). The entitlement routing is owned by RequireSubscription, NOT
  // hardcoded here: in cloud mode with billing ON, a brand-new (unentitled)
  // workspace hitting /connections is transparently routed to /billing, which
  // drives "Start 14-day trial" into the existing Stripe Checkout flow (POST
  // /billing/checkout). When the billing kill-switch is OFF, GET /billing/status
  // reports entitled and the guard renders /connections directly, so a free-launch
  // signup is never bounced to a paywall. Self-host (local) is license-governed, so
  // the guard is a no-op there too. Driving the redirect off the live entitlement
  // state (not a hardcoded path) keeps the CTA correct in every billing posture.
  const [workspaceName, setWorkspaceName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === "authenticated") {
    return <Navigate to="/connections" replace />;
  }

  const doSignUp = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await signUp(email, password, workspaceName);
      navigate("/connections", { replace: true });
    } catch (err) {
      const message = signupErrorMessage(err);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await signUpWithGoogle(workspaceName || undefined);
      navigate("/connections", { replace: true });
    } catch (err) {
      const message = signupErrorMessage(err);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSignUp();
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
          Create your <em>workspace.</em>
        </h1>
        <p className="lead">
          Connect your tools and ConnectAI derives your company brain. No setup project, no dashboards to
          assemble. Just connect, and ask.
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
            label="Workspace name"
            type="text"
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
            autoComplete="organization"
            fullWidth
            size="small"
            inputProps={{ "aria-label": "Workspace name" }}
          />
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
            autoComplete="new-password"
            helperText="At least 8 characters."
            fullWidth
            required
            size="small"
            inputProps={{ minLength: 8, "aria-label": "Password" }}
          />
          <button className="btn btn-primary btn-lg" style={fullBtn} type="submit" disabled={busy}>
            {busy ? "Creating account..." : "Create account"}
          </button>
        </form>

        <p className="muted" style={{ textAlign: "center", marginTop: 18, fontSize: 13 }}>
          Already have an account?{" "}
          <RouterLink to="/login" style={{ color: "var(--accent)", fontWeight: 600 }}>
            Sign in
          </RouterLink>
        </p>
      </div>
    </div>
  );
}
