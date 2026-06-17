/**
 * SetupWizard: the first-run wizard orchestrator (S7 / TASK-8; REQ-U1/E1/W1/S1; AC-1/AC-2).
 *
 * A multi-step, Swiss-grid wizard (variant-2 mockup) that takes a fresh operator from an
 * unconfigured instance to a healthy console with ZERO hand-edited config:
 *   1. Welcome
 *   2. Auth     -> POST /bootstrap/setup + auto-login
 *   3. Inference-> required-model status + pull/progress (local) or endpoint check (byo/hosted)
 *   4. Done     -> Enter console (/health)
 *
 * RESUME (REQ-S1): it is a PUBLIC route, so it self-gates on GET /bootstrap/status + the auth
 * status. If the instance is already configured AND the operator is authenticated, it forwards to
 * /health (the wizard is done). If configured but NOT authenticated, it sends the operator to
 * /login. If unconfigured, it starts at Welcome. Once the admin is provisioned mid-session it
 * advances past the auth step automatically (which is also what a reload after provisioning sees:
 * configured + authed -> /health), so progress is never lost.
 *
 * The persistent left rail (StepIndicator) shows progress; a sticky footer carries the step count +
 * the single Continue / Enter action, gated by per-step readiness.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import CircularProgress from "@mui/material/CircularProgress";

import { useAuth } from "@/context/AuthContext";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";
import { bootstrapStatus } from "@/services/generated/api-client";
import StepIndicator, { type WizardStep } from "@/features/setup/StepIndicator";
import WelcomeStep from "@/features/setup/steps/WelcomeStep";
import AuthStep, { type AuthStepHandle } from "@/features/setup/steps/AuthStep";
import InferenceStep from "@/features/setup/steps/InferenceStep";
import DoneStep from "@/features/setup/steps/DoneStep";

const STEPS: WizardStep[] = [
  { key: "welcome", label: "Welcome" },
  { key: "auth", label: "Administrator" },
  { key: "inference", label: "Inference" },
  { key: "done", label: "Done" },
];

type Gate = "loading" | "wizard" | "to-health" | "to-login";

export default function SetupWizard() {
  const { status: authStatus } = useAuth();
  const config = useRuntimeConfig();
  const navigate = useNavigate();

  const [gate, setGate] = useState<Gate>("loading");
  const [stepIndex, setStepIndex] = useState(0);
  const [adminEmail, setAdminEmail] = useState("");
  const [inferenceReady, setInferenceReady] = useState(
    config.inferenceMode !== "local" && config.inferenceMode !== "unknown",
  );

  // The AuthStep registers a submit handle (only when its busy flips) so the footer can drive it.
  const authHandle = useRef<AuthStepHandle | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Stable so the AuthStep's registration effect runs only when its busy state changes.
  const registerAuthSubmit = useCallback((h: AuthStepHandle) => {
    authHandle.current = h;
    setAuthBusy(h.busy);
  }, []);

  // The gate decision is made EXACTLY ONCE, on the initial mount. It must NOT re-fire when the
  // operator's auth status flips during the wizard: the auth step's own signIn() flips status to
  // "authenticated" mid-flow, and a re-decision would see configured:true + authed and forward to
  // /health, skipping the inference step the operator is meant to complete. `decided` latches the
  // initial decision so the in-wizard state machine owns navigation from there on (a fresh page load
  // re-evaluates the gate and resumes correctly: configured + authed -> /health).
  const decided = useRef(false);

  // Self-gate on mount: bootstrap/status + auth decide whether to show the wizard, forward to the
  // console, or send to login. Local mode only (firebase/oidc have no bootstrap wizard).
  useEffect(() => {
    if (decided.current) return;
    if (config.authMode !== "local") {
      decided.current = true;
      setGate("to-login");
      return;
    }
    if (authStatus === "loading") return; // wait for the session probe before the one-time decision
    let cancelled = false;
    decided.current = true;
    bootstrapStatus()
      .then((s) => {
        if (cancelled) return;
        if (!s.configured) {
          setGate("wizard");
        } else if (authStatus === "authenticated") {
          // Configured + authed: the wizard is finished (e.g. a reload after provisioning).
          setGate("to-health");
        } else {
          // Configured but not authed: there is nothing to set up; go log in.
          setGate("to-login");
        }
      })
      .catch(() => {
        // Non-fatal: default to showing the wizard so a transient status hiccup does not strand a
        // fresh operator. The bootstrap step itself will 410 if it turns out to be configured.
        if (!cancelled) setGate("wizard");
      });
    return () => {
      cancelled = true;
    };
  }, [config.authMode, authStatus]);

  if (gate === "loading") {
    return (
      <Box sx={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <CircularProgress aria-label="Loading setup" />
      </Box>
    );
  }
  if (gate === "to-health") return <Navigate to="/health" replace />;
  if (gate === "to-login") return <Navigate to="/login" replace />;

  const current = STEPS[stepIndex];

  // Per-step footer gating.
  const canContinue = (() => {
    if (current.key === "auth") return !authBusy;
    if (current.key === "inference") return inferenceReady;
    return true;
  })();

  function advance() {
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
  }

  function handleFooterAction() {
    if (current.key === "welcome") {
      advance();
    } else if (current.key === "auth") {
      authHandle.current?.submit();
    } else if (current.key === "inference") {
      advance();
    } else if (current.key === "done") {
      navigate("/health", { replace: true });
    }
  }

  const footerLabel =
    current.key === "done"
      ? "Enter console"
      : current.key === "auth"
        ? authBusy
          ? "Creating administrator..."
          : "Create administrator"
        : "Continue";

  return (
    <Box sx={{ minHeight: "100vh", bgcolor: "background.default", py: { xs: 3, md: 6 } }}>
      <Box sx={{ maxWidth: 920, mx: "auto", px: 3 }}>
        <Box sx={{ mb: 3 }}>
          <Typography
            className="con-mono"
            sx={{ fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "text.secondary" }}
          >
            Connect<b>AI</b> Console
          </Typography>
          <Typography variant="h1" sx={{ mt: 0.5 }}>
            First-run setup
          </Typography>
        </Box>

        <Paper variant="outlined" sx={{ overflow: "hidden" }}>
          <Box sx={{ display: "grid", gridTemplateColumns: { md: "240px 1fr" } }}>
            <Box
              sx={{
                p: 3,
                borderRight: { md: "1px solid" },
                borderBottom: { xs: "1px solid", md: "none" },
                borderColor: { xs: "divider", md: "divider" },
                bgcolor: "background.paper",
              }}
            >
              <Typography
                className="con-mono"
                sx={{ fontSize: 10, letterSpacing: "0.1em", textTransform: "uppercase", color: "text.disabled", mb: 2 }}
              >
                {`Step ${stepIndex + 1} / ${STEPS.length}`}
              </Typography>
              <StepIndicator steps={STEPS} currentIndex={stepIndex} />
            </Box>

            <Box sx={{ p: { xs: 3, md: 4 } }}>
              {current.key === "welcome" ? <WelcomeStep /> : null}
              {current.key === "auth" ? (
                <AuthStep
                  registerSubmit={registerAuthSubmit}
                  onProvisioned={(email) => {
                    setAdminEmail(email);
                    advance();
                  }}
                  onAlreadyConfigured={() => navigate("/health", { replace: true })}
                />
              ) : null}
              {current.key === "inference" ? (
                <InferenceStep onReadyChange={setInferenceReady} />
              ) : null}
              {current.key === "done" ? (
                <DoneStep
                  adminEmail={adminEmail}
                  inferenceMode={config.inferenceMode}
                  modelsReady={inferenceReady}
                />
              ) : null}
            </Box>
          </Box>

          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 2,
              px: { xs: 3, md: 4 },
              py: 2,
              borderTop: "1px solid",
              borderColor: "divider",
              bgcolor: "background.paper",
            }}
          >
            <Typography className="con-mono" sx={{ fontSize: 11, color: "text.secondary" }}>
              {`SETUP ${stepIndex + 1} / ${STEPS.length}`}
              {current.key === "inference" && !inferenceReady ? " · waiting for models" : ""}
            </Typography>
            <Button
              variant="contained"
              size="large"
              onClick={handleFooterAction}
              disabled={!canContinue}
              data-testid="wizard-continue"
            >
              {footerLabel}
            </Button>
          </Box>
        </Paper>
      </Box>
    </Box>
  );
}
