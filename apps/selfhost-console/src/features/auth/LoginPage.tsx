/**
 * LoginPage (self-host console): the local-auth password form.
 *
 * The console is LOCAL-AUTH-FIRST (ADR-1, ADR-3, C-1): the operator reaches a
 * working login in <= 2 steps with no external identity provider. This renders the
 * email + password form that posts POST /auth/local/login via the LocalAuthProvider
 * signIn. NO Firebase, NO Google button, NO public self-signup (the first admin is
 * provisioned by the S2 bootstrap flow, not a signup page).
 *
 * If authMode is NOT "local" (it should never be for a self-host console), we show
 * a clear "this console is for self-host (local auth)" message instead of a sign-in
 * form, so a misconfiguration is obvious rather than silently broken. We never init
 * Firebase here.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";

import { useAuth } from "@/context/AuthContext";
import { useAuthMode } from "@/context/RuntimeConfigContext";
import { ApiError } from "@/services/api";
import { bootstrapStatus } from "@/services/generated/api-client";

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
    // Pre-check (S7): a fresh, unconfigured instance routes to /setup, not /login. The wizard
    // (public route) owns the bootstrap + auto-login. Only the local mode has a bootstrap concept;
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

  // Non-local mode: this console is a self-host (local-auth) artifact. Do not
  // render a sign-in form or init any other provider; state the mismatch plainly.
  if (authMode !== "local") {
    return (
      <Box
        sx={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          p: 3,
        }}
      >
        <Paper sx={{ p: 4, maxWidth: 460 }} role="alert">
          <Typography variant="h2" sx={{ mb: 1 }}>
            Self-host console
          </Typography>
          <Typography color="text.secondary">
            This console is for a self-host instance (local auth). The connected API
            reports auth mode <code className="con-mono">{authMode}</code>, which this
            console does not handle. Set <code className="con-mono">AUTH_MODE=local</code>{" "}
            on the API, or use the cloud app for Firebase/OIDC sign-in.
          </Typography>
        </Paper>
      </Box>
    );
  }

  if (status === "authenticated") {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (ev: FormEvent) => {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(email, password);
      navigate("/", { replace: true });
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        p: 3,
      }}
    >
      <Paper sx={{ p: 4, width: "100%", maxWidth: 400 }}>
        <Typography
          component="div"
          sx={{
            fontFamily: "var(--con-mono)",
            fontSize: 11,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            color: "text.secondary",
            mb: 0.5,
          }}
        >
          ConnectAI Console
        </Typography>
        <Typography variant="h2" sx={{ mb: 0.5 }}>
          Sign in
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 3 }}>
          Self-hosted ConnectAI. Sign in with your administrator credentials.
        </Typography>

        {error ? (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        ) : null}

        <Box
          component="form"
          onSubmit={handleSubmit}
          data-testid="local-login-form"
          sx={{ display: "flex", flexDirection: "column", gap: 2 }}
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
          <Button type="submit" variant="contained" disabled={busy} size="large">
            {busy ? "Signing in..." : "Sign in"}
          </Button>
        </Box>
      </Paper>
    </Box>
  );
}
