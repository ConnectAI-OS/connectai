/**
 * LoginPage: the entry surface.
 *
 * Local dev: sign in to the Firebase Auth EMULATOR as the seeded owner
 * (dev-owner-subject / the seed-emulator-user.ts identity, email
 * fastpuma21@gmail.com). The "Sign in as dev owner" button prefills + mints via
 * the Firebase JS SDK; an email/password form is also available. On success the
 * AuthContext establishes the api session cookie (POST /auth/session) and routes
 * to the feed (/dashboard).
 *
 * Voice: "connecting, not configuring" (design-brief UX principle). No setup
 * project, no config wizard: the founder signs in and the work happens behind
 * the connect action.
 *
 * Production (M7) swaps in the real Firebase sign-in with NO code change beyond
 * env (the emulator host unset -> the SDK talks to the real project).
 *
 * No em dashes (CLAUDE.md).
 */

import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Alert from "@mui/material/Alert";
import Stack from "@mui/material/Stack";

import { useAuth } from "@/context/AuthContext";
import { palette } from "@/theme";

const DEV_OWNER_EMAIL =
  (import.meta.env.VITE_DEV_OWNER_EMAIL as string | undefined) ??
  "fastpuma21@gmail.com";
const DEV_OWNER_PASSWORD =
  (import.meta.env.VITE_DEV_OWNER_PASSWORD as string | undefined) ??
  "dev-owner-password";
const IS_EMULATOR = Boolean(import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_HOST);

export default function LoginPage() {
  const { status, signIn } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState(IS_EMULATOR ? DEV_OWNER_EMAIL : "");
  const [password, setPassword] = useState(IS_EMULATOR ? DEV_OWNER_PASSWORD : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already authed (e.g. a refresh after sign-in): go straight to the feed.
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
      setError(
        err instanceof Error
          ? err.message
          : "Sign-in failed. Check the emulator is running and try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSignIn(email, password);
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
          Connect your tools and ConnectAI derives your company brain. No setup
          project, no dashboards to assemble. Just connect, and ask.
        </Typography>

        {error ? (
          <Alert severity="error" sx={{ mb: 3 }}>
            {error}
          </Alert>
        ) : null}

        <form onSubmit={handleSubmit}>
          <Stack spacing={2.5}>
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
              autoComplete="current-password"
              fullWidth
              required
              inputProps={{ "aria-label": "Password" }}
            />
            <Button
              type="submit"
              variant="contained"
              size="large"
              disabled={busy}
              fullWidth
            >
              {busy ? "Signing in..." : "Sign in"}
            </Button>
          </Stack>
        </form>

        {IS_EMULATOR ? (
          <>
            <Typography
              variant="body2"
              sx={{ color: palette.text.tertiary, mt: 3, mb: 1 }}
            >
              Local development (Firebase Auth emulator):
            </Typography>
            <Button
              variant="outlined"
              fullWidth
              disabled={busy}
              onClick={() => void doSignIn(DEV_OWNER_EMAIL, DEV_OWNER_PASSWORD)}
              data-testid="dev-owner-signin"
            >
              Sign in as dev owner
            </Button>
          </>
        ) : null}
      </Paper>
    </Box>
  );
}
