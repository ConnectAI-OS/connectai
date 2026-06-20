/**
 * AuthStep: wizard step 2 (design-brief moment 1, "clear the Firebase wall"). Collects the
 * one-time setup token + the first admin email/password (+ confirm) + an optional workspace
 * name, validates inline, then:
 *   1. POST /bootstrap/setup (authRequired:false) to provision the first operator;
 *   2. on success, auto-login via the LocalAuthProvider signIn (POST /auth/local/login) with
 *      the same credentials, so the rest of the wizard + console are authenticated.
 *
 * Error mapping (design-brief C-5, name the cause never a trace):
 *   - 401 -> "Invalid setup token" (the token field);
 *   - 410 -> "already set up" (the orchestrator forwards to the console);
 *   - 400 validation -> field errors;
 *   - anything else -> a plain top-line message.
 *
 * The form is self-contained; it calls onProvisioned() once the admin exists AND the
 * auto-login succeeded, so the orchestrator advances to the inference step.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import Alert from "@mui/material/Alert";

import { useAuth } from "@/context/AuthContext";
import { ApiError } from "@/services/api";
import { bootstrapSetup } from "@/services/generated/api-client";
import { StepHeader } from "@/features/setup/StepHeader";

const PASSWORD_MIN = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AuthStepHandle {
  busy: boolean;
  submit: () => void;
}

interface FieldErrors {
  token?: string;
  email?: string;
  password?: string;
  confirm?: string;
}

export default function AuthStep({
  onProvisioned,
  onAlreadyConfigured,
  registerSubmit,
}: {
  /** Called once the admin exists AND auto-login succeeded; carries the admin email for the summary. */
  onProvisioned: (adminEmail: string) => void;
  onAlreadyConfigured: () => void;
  // The orchestrator's footer Continue drives this step's submit; we hand it a submit fn + busy.
  registerSubmit: (handle: AuthStepHandle) => void;
}) {
  const { signIn } = useAuth();

  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [topError, setTopError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function validate(): FieldErrors {
    const errs: FieldErrors = {};
    if (!token.trim()) errs.token = "The one-time setup token is required.";
    if (!EMAIL_RE.test(email.trim())) errs.email = "Enter a valid email address.";
    if (password.length < PASSWORD_MIN) errs.password = `Use at least ${PASSWORD_MIN} characters.`;
    if (confirm !== password) errs.confirm = "Passwords do not match.";
    return errs;
  }

  async function doSubmit() {
    setTopError(null);
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setBusy(true);
    try {
      await bootstrapSetup({
        token: token.trim(),
        email: email.trim(),
        password,
        ...(workspaceName.trim() ? { workspaceName: workspaceName.trim() } : {}),
      });
      // Provisioned. Auto-login with the same creds so the inference step is authenticated.
      await signIn(email.trim(), password);
      onProvisioned(email.trim());
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setFieldErrors({ token: "Invalid setup token. Copy it again from your container logs." });
        } else if (err.status === 410) {
          // Already configured: the surface is closed. Forward to the console.
          onAlreadyConfigured();
        } else if (err.status === 400) {
          setTopError("Some fields are invalid. Check the highlighted fields and try again.");
        } else {
          setTopError(err.message || "Setup failed. Check the API is reachable.");
        }
      } else {
        setTopError("Setup failed. Check the API is reachable.");
      }
    } finally {
      setBusy(false);
    }
  }

  // Keep a stable submit ref so the registered handle does not churn the parent on every keystroke.
  const submitRef = useRef(doSubmit);
  submitRef.current = doSubmit;

  // Register the submit handle with the orchestrator. We re-register only when `busy` flips (the
  // footer reads busy to gate + label), NOT on every keystroke, so the parent does not re-render in
  // a render-phase setState loop.
  useEffect(() => {
    registerSubmit({ busy, submit: () => void submitRef.current() });
  }, [busy, registerSubmit]);

  const handleFormSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSubmit();
  };

  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      <StepHeader title="Create your administrator">
        Self-host uses a local password login. No Google, no external identity provider.
      </StepHeader>

      <Box
        sx={{
          border: "1px solid var(--line)",
          borderRadius: "var(--radius-md)",
          background: "var(--panel-sunken)",
          p: "16px",
          display: "grid",
          gap: "8px",
        }}
      >
        <Box
          component="label"
          sx={{
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "var(--fg-muted)",
          }}
        >
          One-time setup token
        </Box>
        <TextField
          label="One-time setup token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          error={Boolean(fieldErrors.token)}
          helperText={fieldErrors.token}
          fullWidth
          required
          size="small"
          autoComplete="off"
          inputProps={{ "aria-label": "One-time setup token", className: "con-mono" }}
        />
        <Box
          component="p"
          sx={{
            m: 0,
            fontFamily: "var(--font-sans)",
            fontSize: 12,
            color: "var(--fg-subtle)",
            lineHeight: 1.5,
          }}
        >
          Copy it from your container logs:{" "}
          <Box component="code" className="con-mono">
            docker compose logs api | grep -i setup
          </Box>
          . It&apos;s invalidated the instant this administrator is created.
        </Box>
      </Box>

      {topError ? (
        <Alert severity="error" role="alert">
          {topError}
        </Alert>
      ) : null}

      <Box
        component="form"
        onSubmit={handleFormSubmit}
        data-testid="setup-auth-form"
        sx={{ display: "grid", gap: 2 }}
      >
        <TextField
          label="Administrator email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={Boolean(fieldErrors.email)}
          helperText={fieldErrors.email}
          fullWidth
          required
          size="small"
          autoComplete="username"
          inputProps={{ "aria-label": "Administrator email" }}
        />
        <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { sm: "1fr 1fr" } }}>
          <TextField
            label="Password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={Boolean(fieldErrors.password)}
            helperText={fieldErrors.password ?? `At least ${PASSWORD_MIN} characters.`}
            fullWidth
            required
            size="small"
            autoComplete="new-password"
            inputProps={{ "aria-label": "Password" }}
          />
          <TextField
            label="Confirm password"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={Boolean(fieldErrors.confirm)}
            helperText={fieldErrors.confirm}
            fullWidth
            required
            size="small"
            autoComplete="new-password"
            inputProps={{ "aria-label": "Confirm password" }}
          />
        </Box>
        <TextField
          label="Workspace name (optional)"
          value={workspaceName}
          onChange={(e) => setWorkspaceName(e.target.value)}
          fullWidth
          size="small"
          placeholder="My Workspace"
          inputProps={{ "aria-label": "Workspace name" }}
        />
        {/* Hidden submit so Enter submits the form; the visible action is the wizard footer. */}
        <button type="submit" style={{ display: "none" }} aria-hidden tabIndex={-1} />
      </Box>
    </Box>
  );
}
