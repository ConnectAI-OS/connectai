/**
 * SettingsPage (S9, TASK-21; REQ-U1, the day-2 "config is not write-once" promise). The operator's
 * day-2 config surface. ADR-5 self-disables the first-run wizard once configured, so without this
 * surface any later config change would regress to hand-editing .env (the exact thing the spec set
 * out to eliminate). This page proves config is NOT write-once via the ONE value that is genuinely
 * runtime-editable, the admin password, and frames the rest HONESTLY: env-pinned values are shown
 * read-only with a clear "change these in your compose/.env and redeploy" note.
 *
 *   a. Change password (the runtime-editable surface): current + new + confirm, inline-validated
 *      (new min length, confirm match, current non-empty), submit -> POST /auth/local/password
 *      (changeLocalPassword). The change takes effect immediately (the next login uses the new
 *      password) with NO rebuild. Error mapping (name the cause, never a trace, design-brief C-5):
 *      a wrong current password is a 403 with code current_password_incorrect (S9 review race-1/2:
 *      NOT a 401, so the global onUnauthorized hook does not redirect to /login and apiRequest does
 *      not retry the attempt) -> "Your current password is incorrect." (the inline field error);
 *      429 -> "Too many attempts...", 400 -> field errors, else a plain top-line. mountedRef +
 *      AbortController + a double-submit guard (the S7/S8 review discipline: no setState after
 *      unmount).
 *
 *   b. Instance configuration (read-only): authMode, inference mode/provider, and publicBaseUrl from
 *      the runtime config (GET /config), with the truthful note that these are pinned by env and
 *      changing them needs a compose/.env edit + redeploy. This is what makes the day-2 story honest:
 *      not everything is runtime-editable, but the password is.
 *
 * The password surface is only meaningful in AUTH_MODE=local (the endpoint 404s otherwise); off
 * local we hide the form and say so.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";

import PageHeader from "@/components/PageHeader";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import { ApiError } from "@/services/api";
import { changeLocalPassword } from "@/services/generated/api-client";

const PASSWORD_MIN = 8;

// The token card the mockup uses for both sections (DESIGN 6.9): hairline border,
// panel fill, soft card shadow, large radius. Light + dark both resolve from tokens.
const cardSx = {
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-lg)",
  background: "var(--panel)",
  boxShadow: "var(--shadow-card)",
  p: 3,
} as const;

// A card section title: sans, 16px, weight 600, strong-fg (the mockup's <h2>).
const cardTitleSx = {
  fontFamily: "var(--font-sans)",
  fontSize: 16,
  fontWeight: 600,
  color: "var(--fg-strong)",
  m: 0,
} as const;

interface FieldErrors {
  current?: string;
  next?: string;
  confirm?: string;
}

// The human-readable label for each runtime inference mode (the read-only config
// row). The self-host install contract is endpoint-first even when the endpoint
// happens to be a host-local Ollama /v1.
const INFERENCE_LABEL: Record<string, string> = {
  local: "Configured endpoint (local Ollama /v1)",
  byo: "Configured endpoint (OpenAI-compatible BYO)",
  hosted: "ConnectAI managed gateway (misconfigured for self-host)",
  unknown: "Configured endpoint unknown (/config unavailable)",
};

const AUTH_LABEL: Record<string, string> = {
  local: "Local password (first-party)",
  firebase: "Firebase",
  oidc: "OIDC (external IdP)",
};

function changeErrorMessage(err: unknown): { top?: string; fields?: FieldErrors } {
  if (err instanceof ApiError) {
    // A wrong current password is a 403 current_password_incorrect (S9 review race-1/race-2): the
    // backend returns a DISTINCT non-401 status precisely so this sad path does NOT trip the global
    // onUnauthorized redirect or the apiRequest 401-retry. Key on the CODE (status as a fallback).
    if (err.code === "current_password_incorrect" || err.status === 403)
      return { fields: { current: "Your current password is incorrect." } };
    if (err.status === 429) return { top: "Too many attempts. Wait a moment and try again." };
    if (err.status === 400) return { top: "Some fields are invalid. Check the highlighted fields and try again." };
    return { top: err.message || "Could not change the password. Check the API is reachable." };
  }
  return { top: "Could not change the password. Check the API is reachable." };
}

function ConfigRow({ label, value }: { label: string; value: string }) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: { sm: "190px 1fr" },
        gap: { xs: 0.25, sm: 2 },
        py: 1.375,
        borderBottom: "1px solid var(--line-subtle)",
        "&:last-of-type": { borderBottom: "none" },
      }}
    >
      <Typography
        component="span"
        sx={{
          fontFamily: "var(--con-mono)",
          fontSize: 10,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: "var(--fg-subtle)",
          pt: 0.25,
        }}
      >
        {label}
      </Typography>
      <Typography
        component="span"
        sx={{ fontFamily: "var(--con-mono)", fontSize: 13, color: "var(--fg)", wordBreak: "break-all" }}
        data-testid={`config-${label.toLowerCase().replace(/\s+/g, "-")}`}
      >
        {value || "(not set)"}
      </Typography>
    </Box>
  );
}

export default function SettingsPage() {
  const config = useRuntimeConfig();
  const isLocal = config.authMode === "local";

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [topError, setTopError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  function validate(): FieldErrors {
    const errs: FieldErrors = {};
    if (!current) errs.current = "Enter your current password.";
    if (next.length < PASSWORD_MIN) errs.next = `Use at least ${PASSWORD_MIN} characters.`;
    if (confirm !== next) errs.confirm = "Passwords do not match.";
    return errs;
  }

  async function doSubmit() {
    if (busy) return; // double-submit guard
    setTopError(null);
    setSuccess(false);
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    try {
      await changeLocalPassword({ currentPassword: current, newPassword: next }, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setSuccess(true);
      setFieldErrors({});
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      const mapped = changeErrorMessage(err);
      if (mapped.fields) setFieldErrors(mapped.fields);
      if (mapped.top) setTopError(mapped.top);
    } finally {
      if (mountedRef.current && abortRef.current === controller) setBusy(false);
    }
  }

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSubmit();
  };

  return (
    <Box component="section" aria-labelledby="settings-title" sx={{ maxWidth: 720, display: "grid", gap: 2.75 }}>
      <PageHeader
        section="Admin / settings"
        title="Settings"
        titleId="settings-title"
        description="Change values that take effect at runtime, and review the env-pinned configuration of this instance."
      />

      {/* a. Change password: the runtime-editable surface (config is not write-once). */}
      <Box sx={{ ...cardSx, display: "grid", gap: 2 }}>
        <Box>
          <Typography component="h2" sx={{ ...cardTitleSx, mb: 0.5 }}>
            Change administrator password
          </Typography>
          <Typography sx={{ fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.55 }}>
            Takes effect immediately. The next sign-in uses your new password, with no restart or redeploy.
          </Typography>
        </Box>

        {!isLocal ? (
          <Alert severity="info" role="status">
            Password change is available only for local-auth instances. This instance uses{" "}
            <code className="con-mono">{config.authMode}</code> auth, so credentials are managed by that
            provider.
          </Alert>
        ) : (
          <>
            {success ? (
              <Alert severity="success" role="status" onClose={() => setSuccess(false)} data-testid="password-success">
                Your password has been changed. Use the new password the next time you sign in.
              </Alert>
            ) : null}
            {topError ? (
              <Alert severity="error" role="alert">
                {topError}
              </Alert>
            ) : null}

            <Box
              component="form"
              onSubmit={handleSubmit}
              data-testid="change-password-form"
              sx={{ display: "grid", gap: 1.75, maxWidth: 420 }}
            >
              <TextField
                label="Current password"
                type="password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                error={Boolean(fieldErrors.current)}
                helperText={fieldErrors.current}
                fullWidth
                required
                size="small"
                autoComplete="current-password"
                inputProps={{ "aria-label": "Current password" }}
              />
              <TextField
                label="New password"
                type="password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                error={Boolean(fieldErrors.next)}
                helperText={fieldErrors.next ?? `At least ${PASSWORD_MIN} characters.`}
                fullWidth
                required
                size="small"
                autoComplete="new-password"
                inputProps={{ "aria-label": "New password" }}
              />
              <TextField
                label="Confirm new password"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                error={Boolean(fieldErrors.confirm)}
                helperText={fieldErrors.confirm}
                fullWidth
                required
                size="small"
                autoComplete="new-password"
                inputProps={{ "aria-label": "Confirm new password" }}
              />
              <Box>
                <Button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                  data-testid="change-password-submit"
                  disableRipple
                  sx={{ textTransform: "none" }}
                >
                  {busy ? "Changing..." : "Change password"}
                </Button>
              </Box>
            </Box>
          </>
        )}
      </Box>

      {/* b. Instance configuration: read-only, env-pinned. The honest day-2 framing. */}
      <Box sx={{ ...cardSx, display: "grid", gap: 1.5 }}>
        <Box>
          <Typography component="h2" sx={{ ...cardTitleSx, mb: 0.5 }}>
            Instance configuration
          </Typography>
          <Typography sx={{ fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.55 }}>
            These values are pinned by this instance's environment. To change them, edit your{" "}
            <code className="con-mono">compose</code> / <code className="con-mono">.env</code> and redeploy. They are
            not editable at runtime.
          </Typography>
        </Box>

        <Box sx={{ display: "grid" }}>
          <ConfigRow label="Auth mode" value={AUTH_LABEL[config.authMode] ?? config.authMode} />
          <ConfigRow label="Inference" value={INFERENCE_LABEL[config.inferenceMode] ?? config.inferenceMode} />
          <ConfigRow label="Public base URL" value={config.publicBaseUrl} />
        </Box>
      </Box>
    </Box>
  );
}
