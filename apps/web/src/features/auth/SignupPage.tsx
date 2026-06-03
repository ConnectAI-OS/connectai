/**
 * SignupPage: the create-account surface.
 *
 * A brand-new identity creates an account here (email/password or Google),
 * which provisions a User + Workspace (OWNER) via POST /auth/signup, then
 * establishes the api session cookie and lands on /dashboard. RequireSubscription
 * then routes a brand-new workspace to /billing to start the 14-day trial.
 *
 * Voice: "connecting, not configuring" (design-brief UX principle). No setup
 * project, no config wizard: name the workspace, and the work happens behind the
 * connect action.
 *
 * Mirrors LoginPage's MUI Paper layout. Errors run through the shared
 * firebaseAuthMessage map (silent when it returns null, e.g. a dismissed popup).
 *
 * No em dashes (CLAUDE.md).
 */

import { useState, type FormEvent } from "react";
import { Link as RouterLink, Navigate, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Alert from "@mui/material/Alert";
import Stack from "@mui/material/Stack";
import Link from "@mui/material/Link";

import Divider from "@mui/material/Divider";
import { GoogleIcon } from "@/components/icons/GoogleIcon";

import { useAuth } from "@/context/AuthContext";
import { firebaseAuthMessage } from "@/features/auth/authErrors";
import { ApiError } from "@/services/api";
import { palette } from "@/theme";

// Resolve a thrown error to the message to show, or null to stay silent. An
// ApiError from the server (e.g. the 409 "already registered" from createSignup)
// carries the route's own message, which we surface verbatim. Everything else is
// a Firebase auth error and goes through the shared friendly map (which returns
// null for a dismissed popup).
function signupErrorMessage(err: unknown): string | null {
  if (err instanceof ApiError) return err.message;
  return firebaseAuthMessage(err);
}

export default function SignupPage() {
  const { status, signUp, signUpWithGoogle } = useAuth();
  const navigate = useNavigate();

  const [workspaceName, setWorkspaceName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already authed (e.g. a refresh after sign-up): go straight to the feed.
  if (status === "authenticated") {
    return <Navigate to="/dashboard" replace />;
  }

  const doSignUp = async () => {
    // Guard a same-tick double click that fires before the disabled prop re-renders.
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await signUp(email, password, workspaceName);
      navigate("/dashboard", { replace: true });
    } catch (err) {
      // null means stay silent (the shared map swallows e.g. dismissed popups);
      // an ApiError surfaces the server's own message (e.g. the 409 conflict).
      const message = signupErrorMessage(err);
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    // Guard a same-tick double click that fires before the disabled prop re-renders.
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      // The workspace-name field feeds both paths.
      await signUpWithGoogle(workspaceName || undefined);
      navigate("/dashboard", { replace: true });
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
    <Box
      sx={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: "background.default",
        p: 2,
      }}
    >
      <Paper sx={{ p: 5, maxWidth: 440, width: "100%" }}>
        <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
          ConnectAI
        </Typography>
        <Typography
          variant="body1"
          sx={{ color: palette.text.secondary, mb: 4 }}
        >
          Create your workspace. Connect your tools and ConnectAI derives your
          company brain. No setup project, no dashboards to assemble. Just
          connect, and ask.
        </Typography>

        {error ? (
          <Alert severity="error" sx={{ mb: 3 }}>
            {error}
          </Alert>
        ) : null}

        <Button
          variant="outlined"
          size="large"
          fullWidth
          disabled={busy}
          startIcon={<GoogleIcon />}
          onClick={() => void handleGoogle()}
          sx={{ mb: 3 }}
        >
          Continue with Google
        </Button>
        <Divider sx={{ mb: 3, color: palette.text.tertiary }}>or</Divider>

        <form onSubmit={handleSubmit}>
          <Stack spacing={2.5}>
            <TextField
              label="Workspace name"
              type="text"
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              autoComplete="organization"
              fullWidth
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
              inputProps={{ minLength: 8, "aria-label": "Password" }}
            />
            <Button
              type="submit"
              variant="contained"
              size="large"
              disabled={busy}
              fullWidth
            >
              {busy ? "Creating account..." : "Create account"}
            </Button>
          </Stack>
        </form>

        <Typography
          variant="body2"
          sx={{ color: palette.text.tertiary, mt: 3, textAlign: "center" }}
        >
          Already have an account?{" "}
          <Link component={RouterLink} to="/login">
            Sign in
          </Link>
        </Typography>
      </Paper>
    </Box>
  );
}
