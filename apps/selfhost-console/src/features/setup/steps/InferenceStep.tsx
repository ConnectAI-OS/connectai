/**
 * InferenceStep: wizard step 3 (design-brief moment 5 / REQ-O3 / REQ-S2; AC-5 reassurance).
 * Shows the configured inference provider and gates "ready to query" until the required models
 * are present.
 *
 *   - mode "local" (Ollama): list the required chat + embed models with a present / missing /
 *     pulling status. For each MISSING model a Download action (POST pull) with a live progress
 *     bar driven by polling GET /setup/inference/models (~1.5s) while anything is pulling. The
 *     "ready to query" indicator stays off until every required model is present.
 *   - mode "byo" / "hosted": show the configured endpoint / mode + a reachability line; ready
 *     immediately (no on-box model to pull).
 *
 * It reports readiness up via onReadyChange so the orchestrator footer can gate Continue. A clear
 * "your inference runs on your own infrastructure" note states the privacy promise plainly.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import LinearProgress from "@mui/material/LinearProgress";
import Alert from "@mui/material/Alert";

import { ApiError } from "@/services/api";
import {
  getSetupInferenceModels,
  pullSetupInferenceModel,
} from "@/services/generated/api-client";
import type { SetupInferenceModels } from "@/services/generated/api-types";
import WizardNote from "@/features/setup/WizardNote";

const POLL_MS = 1500;

type ModelItem = SetupInferenceModels["models"][number];

function StatusPill({ status }: { status: ModelItem["status"] }) {
  const label = status === "present" ? "Ready" : status === "pulling" ? "Downloading" : "Not downloaded";
  const color =
    status === "present" ? "success.main" : status === "pulling" ? "info.main" : "text.secondary";
  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
        fontFamily: "var(--con-mono)",
        fontSize: 11,
        color,
      }}
    >
      <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color }} />
      {label}
    </Box>
  );
}

export default function InferenceStep({
  onReadyChange,
}: {
  onReadyChange: (ready: boolean) => void;
}) {
  const [state, setState] = useState<SetupInferenceModels | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);
  const [pullingNames, setPullingNames] = useState<Set<string>>(new Set());
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await getSetupInferenceModels();
      setState(data);
      setLoadError(null);
      onReadyChange(data.ready);
      return data;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Could not read inference status.";
      setLoadError(msg);
      return null;
    }
  }, [onReadyChange]);

  // Initial load.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while any model is pulling (locally) or while we have an outstanding pull request.
  useEffect(() => {
    const anyPulling =
      (state?.models.some((m) => m.status === "pulling") ?? false) || pullingNames.size > 0;
    if (anyPulling && pollRef.current === null) {
      pollRef.current = setInterval(() => void refresh(), POLL_MS);
    }
    if (!anyPulling && pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (pollRef.current !== null) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [state, pullingNames, refresh]);

  async function handleDownload(model: ModelItem) {
    setPullError(null);
    setPullingNames((prev) => new Set(prev).add(model.name));
    try {
      await pullSetupInferenceModel({ model: model.name });
      await refresh();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.code === "inference_unreachable"
            ? "Ollama is not reachable; cannot start the download."
            : err.message
          : "Could not start the download.";
      setPullError(msg);
      setPullingNames((prev) => {
        const next = new Set(prev);
        next.delete(model.name);
        return next;
      });
    }
  }

  if (!state && !loadError) {
    return (
      <Box sx={{ display: "grid", gap: 2 }}>
        <Typography variant="h2">Confirm inference</Typography>
        <Typography color="text.secondary">Checking your inference configuration...</Typography>
        <LinearProgress aria-label="Loading inference status" />
      </Box>
    );
  }

  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      <Box>
        <Typography variant="h2" sx={{ mb: 0.5 }}>
          Confirm inference
        </Typography>
        <Typography color="text.secondary">
          {state?.mode === "local"
            ? "Your instance runs inference on a local Ollama. Download the required models to enable querying."
            : state?.mode === "byo"
              ? "Your instance uses your own hosted inference endpoint."
              : "Inference mode."}
        </Typography>
      </Box>

      <WizardNote title="Your inference runs on your own infrastructure">
        All generation and embeddings run on the model you configure here. No prompt or document
        content leaves this instance for ConnectAI&apos;s hosted inference.
      </WizardNote>

      {loadError ? (
        <Alert severity="error" role="alert">
          {loadError}
        </Alert>
      ) : null}
      {pullError ? (
        <Alert severity="error" role="alert">
          {pullError}
        </Alert>
      ) : null}

      {state ? (
        <Box
          sx={{
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 1,
            p: 2,
            display: "grid",
            gap: 0.5,
          }}
        >
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
              {state.mode === "local"
                ? "Local Ollama"
                : state.mode === "byo"
                  ? "Bring-your-own hosted endpoint"
                  : "Hosted inference"}
            </Typography>
            <Box
              component="span"
              className="con-mono"
              sx={{ fontSize: 11, color: state.reachable ? "success.main" : "warning.main" }}
            >
              {state.reachable ? "reachable" : "unreachable"}
            </Box>
          </Box>
          {state.detail ? (
            <Typography variant="body2" color="text.secondary" className="con-mono" sx={{ fontSize: 12 }}>
              {state.detail}
            </Typography>
          ) : null}
        </Box>
      ) : null}

      {state?.mode === "local" ? (
        <Box sx={{ display: "grid", gap: 1.5 }}>
          {state.models.map((m) => (
            <Box
              key={m.name}
              data-testid={`model-row-${m.role}`}
              sx={{
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 1,
                p: 2,
                display: "grid",
                gap: 1,
              }}
            >
              <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 2 }}>
                <Box sx={{ display: "grid" }}>
                  <Typography
                    className="con-mono"
                    sx={{ fontSize: 13, fontWeight: 600 }}
                  >
                    {m.name}
                  </Typography>
                  <Typography sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
                    {m.role === "chat" ? "chat / generation" : "embeddings"}
                  </Typography>
                </Box>
                <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                  <StatusPill status={m.status} />
                  {m.status === "missing" ? (
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={() => void handleDownload(m)}
                      data-testid={`download-${m.role}`}
                    >
                      Download
                    </Button>
                  ) : null}
                </Box>
              </Box>
              {m.status === "pulling" ? (
                <Box sx={{ display: "grid", gap: 0.5 }}>
                  <LinearProgress
                    variant={typeof m.progressPct === "number" ? "determinate" : "indeterminate"}
                    value={m.progressPct ?? 0}
                    aria-label={`Downloading ${m.name}`}
                  />
                  <Typography className="con-mono" sx={{ fontSize: 11, color: "text.secondary" }}>
                    {typeof m.progressPct === "number" ? `${m.progressPct}%` : "starting..."}
                  </Typography>
                </Box>
              ) : null}
            </Box>
          ))}
        </Box>
      ) : null}

      <Box
        data-testid="ready-indicator"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          p: 1.5,
          borderRadius: 1,
          bgcolor: state?.ready ? "success.main" : "action.hover",
          color: state?.ready ? "success.contrastText" : "text.secondary",
        }}
      >
        <Box aria-hidden sx={{ fontFamily: "var(--con-mono)", fontWeight: 700 }}>
          {state?.ready ? "✓" : "•"}
        </Box>
        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
          {state?.ready ? "Ready to query" : "Not ready: required models are still downloading"}
        </Typography>
      </Box>
    </Box>
  );
}
