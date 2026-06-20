/**
 * LoginPage (self-host console): the local-auth password form, re-skinned to the
 * shared onboarding card (.onb / .onb-card), the same surface apps/web's local-auth
 * login uses. Editorial card: brand mark, "ConnectAI Console" eyebrow, serif "Sign
 * in", lead, email + password, error banner, and the "no external identity provider"
 * footer (DESIGN 6.3).
 *
 * The console is LOCAL-AUTH-FIRST (ADR-1, ADR-3, C-1): the operator reaches a working
 * login in <= 2 steps with no external identity provider. This posts POST
 * /auth/local/login via the LocalAuthProvider signIn. NO Firebase, NO Google button,
 * NO public self-signup (the first admin is provisioned by the bootstrap wizard).
 *
 * If authMode is NOT "local" (it should never be for a self-host console), we show a
 * clear "this console is for self-host (local auth)" message instead of a sign-in
 * form, so a misconfiguration is obvious. We never init Firebase here.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import TextField from "@mui/material/TextField";

import connectaiMark from "@/assets/connectai-mark.svg";
import connectaiMarkPaper from "@/assets/connectai-mark-paper.svg";
import { useAuth } from "@/context/AuthContext";
import { useAuthMode } from "@/context/RuntimeConfigContext";
import { useThemeMode } from "@/context/ThemeModeContext";
import { ApiError, apiBaseUrl } from "@/services/api";
import { bootstrapStatus } from "@/services/generated/api-client";

/**
 * A post-login destination passed as ?returnTo=. The MCP OAuth authorize flow
 * (GET /mcp/oauth/authorize) bounces an unauthenticated operator here, and after
 * sign-in we send the browser back to complete the grant. SECURITY: only an
 * absolute URL on the API origin (where /mcp/oauth/authorize lives) is honored, so
 * this can never be an open redirect to an attacker site. Anything else is ignored
 * and the operator lands on the console home.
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

function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    // Name the failure, never a trace (design-brief C-5). 401 -> bad credentials.
    if (err.status === 401) return "Incorrect email or password.";
    if (err.status === 429) return "Too many attempts. Wait a moment and try again.";
    return err.message || "Sign-in failed. Check the API is reachable.";
  }
  return "Sign-in failed. Check the API is reachable.";
}

export default function LoginPage() {
  const { status, signIn } = useAuth();
  const authMode = useAuthMode();
  const { mode } = useThemeMode();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // While we have not yet learned whether the instance is configured, show nothing
  // jarring: an unconfigured instance has NO operator to log in, so we send the operator
  // into the first-run wizard instead of presenting a login form for a non-existent account.
  const [toWizard, setToWizard] = useState(false);

  useEffect(() => {
    // Pre-check: a fresh, unconfigured instance routes to /setup, not /login. The wizard
    // (public route) owns the bootstrap + auto-login. Only local mode has a bootstrap concept;
    // a status failure is non-fatal (we just render the login form).
    let cancelled = false;
    if (authMode !== "local") return;
    bootstrapStatus()
      .then((s) => {
        if (!cancelled && !s.configured) setToWizard(true);
      })
      .catch(() => {
        /* non-fatal: fall through to the login form */
      });
    return () => {
      cancelled = true;
    };
  }, [authMode]);

  if (toWizard) {
    return <Navigate to="/setup" replace />;
  }

  const brandMark = mode === "dark" ? connectaiMarkPaper : connectaiMark;

  // Non-local mode: this console is a self-host (local-auth) artifact. Do not render a
  // sign-in form or init any other provider; state the mismatch plainly, on the same card.
  if (authMode !== "local") {
    return (
      <div className="onb">
        <div className="onb-card" role="alert">
          <div className="onb-brand">
            <img src={brandMark} alt="" />
            <span className="wm">
              Connect<b>AI</b>
            </span>
          </div>
          <h1>Self-host console</h1>
          <p className="lead">
            This console is for a self-host instance (local auth). The connected API reports
            auth mode <code className="con-mono">{authMode}</code>, which this console does not
            handle. Set <code className="con-mono">AUTH_MODE=local</code> on the API, or use the
            cloud app for Firebase/OIDC sign-in.
          </p>
        </div>
      </div>
    );
  }

  const returnTo = getValidReturnTo();

  if (status === "authenticated") {
    // Already signed in: complete an in-flight OAuth authorize bounce-back if present
    // (full navigation, it is on the API origin), else land on the console home.
    if (returnTo) {
      window.location.assign(returnTo);
      return null;
    }
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(email, password);
      // After sign-in, return to the OAuth authorize flow if we were bounced here,
      // otherwise the console home.
      if (returnTo) {
        window.location.assign(returnTo);
      } else {
        navigate("/", { replace: true });
      }
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-brand">
          <img src={brandMark} alt="" />
          <span className="wm">
            Connect<b>AI</b>
          </span>
        </div>
        <div className="eyebrow" style={{ marginBottom: 6 }}>
          ConnectAI Console
        </div>
        <h1>Sign in</h1>
        <p className="lead">Self-hosted ConnectAI. Sign in with your administrator credentials.</p>

        {error ? (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "11px 14px",
              marginBottom: 16,
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--alert)",
              background: "color-mix(in srgb, var(--alert) 10%, transparent)",
              color: "var(--alert)",
              fontSize: 13,
            }}
          >
            {error}
          </div>
        ) : null}

        <form
          onSubmit={handleSubmit}
          data-testid="local-login-form"
          style={{ display: "flex", flexDirection: "column", gap: 16 }}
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
          <button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={busy}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {busy ? "Signing in..." : "Sign in"}
          </button>
        </form>

        <p
          className="mono"
          style={{
            textAlign: "center",
            marginTop: 18,
            fontSize: 11,
            color: "var(--fg-subtle)",
          }}
        >
          No external identity provider, local password only
        </p>
      </div>
    </div>
  );
}
