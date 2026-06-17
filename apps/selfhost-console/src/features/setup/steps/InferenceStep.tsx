/**
 * InferenceStep: wizard step 3 (design-brief moment 5 / REQ-O3 / REQ-S2; AC-5 reassurance).
 * Shows the configured inference provider and gates "ready to query" until the required models
 * are present.
 *
 *   - mode "local" (host-local Ollama /v1 endpoint): list the required chat + embed models with a
 *     present / missing / pulling status. For each MISSING model a Download action (POST pull) with
 *     a live progress bar driven by polling GET /setup/inference/models (~1.5s) while anything is
 *     pulling. The "ready to query" indicator stays off until every required model is present.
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
  // race-7: names whose pull POST is still in flight (issued, not yet acked). The server marks the
  // registry 'pulling' synchronously on the POST handshake, so a GET after the POST reports 'pulling'
  // and the reconciliation below never prunes a freshly-issued pull. But the WINDOW before the POST
  // resolves (the handshake itself is in flight) can still land a poll tick that reads the server's
  // pre-handshake 'missing'. We exempt these in-flight names from the reconciliation prune so the
  // optimistic 'pulling' UI persists and Download stays disabled until the POST is acked.
  const inFlightPullsRef = useRef<Set<string>>(new Set());
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // race-2: guard every setState behind a mounted check (the cancelled/mountedRef pattern used in
  // LocalAuthContext/RuntimeConfigContext) so a poll or pull that resolves after unmount is a no-op.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await getSetupInferenceModels();
      if (!mountedRef.current) return null;
      setState(data);
      setLoadError(null);
      // race-1: reconcile the optimistic pullingNames against the authoritative server state. Prune
      // any name the server no longer reports as 'pulling' (now 'present' or 'missing'), so once a
      // model reports present the local pulling flag clears, anyPulling goes false, and the poll stops
      // (instead of polling forever after a successful pull).
      // race-7: exempt names whose pull POST is still in flight. The server fix makes a GET after the
      // POST report 'pulling', but a poll tick that lands DURING the POST handshake can still read the
      // pre-handshake 'missing'; pruning then would drop the optimistic name, vanish the progress bar,
      // and re-enable Download (double-POST risk). Keep these until the POST is acked or rolled back.
      setPullingNames((prev) =>
        new Set(
          [...prev].filter(
            (n) =>
              inFlightPullsRef.current.has(n) ||
              data.models.find((m) => m.name === n)?.status === "pulling",
          ),
        ),
      );
      onReadyChange(data.ready);
      return data;
    } catch (err) {
      if (!mountedRef.current) return null;
      const msg = err instanceof ApiError ? err.message : "Could not read inference status.";
      setLoadError(msg);
      return null;
    }
  }, [onReadyChange]);

  // Initial load.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // race-6: drive the poll lifecycle off a stable boolean so the effect does not tear down and
  // recreate the interval every refresh tick. The interval callback re-reads `refresh` (stable via
  // useCallback), so a stable interval is correct.
  const shouldPoll =
    (state?.models.some((m) => m.status === "pulling") ?? false) || pullingNames.size > 0;

  // Poll while any model is pulling (locally) or while we have an outstanding pull request.
  useEffect(() => {
    if (shouldPoll && pollRef.current === null) {
      pollRef.current = setInterval(() => void refresh(), POLL_MS);
    }
    if (!shouldPoll && pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (pollRef.current !== null) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [shouldPoll, refresh]);

  async function handleDownload(model: ModelItem) {
    setPullError(null);
    setPullingNames((prev) => new Set(prev).add(model.name));
    // race-7: mark the pull in flight so a poll tick that lands during the POST handshake does not
    // prune the optimistic name (the server reports 'pulling' only once the handshake completes).
    inFlightPullsRef.current.add(model.name);
    // race-5: keep the two awaits separate. Only a rejection of the pull POST itself is a
    // start-failure (show the message + roll back the pulling flag). A failure of the FOLLOW-UP
    // refresh must not be misreported as a pull error nor clear the pulling flag (the pull DID start;
    // the next poll tick will reconcile). race-2: bail before any setState if we have unmounted.
    try {
      await pullSetupInferenceModel({ model: model.name });
    } catch (err) {
      // race-7: the POST resolved (rejected): the name is no longer in flight, so the reconciliation
      // may prune it. Clear the exemption BEFORE the rollback so a stale exemption cannot pin it.
      inFlightPullsRef.current.delete(model.name);
      if (!mountedRef.current) return;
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
      return;
    }
    // The pull started. Refresh to reflect "pulling" promptly; a refresh failure is handled inside
    // refresh() (sets loadError) and never rolls back the pulling flag.
    await refresh();
    // race-7 (airtight): drop the in-flight exemption ONLY AFTER the authoritative follow-up refresh
    // reconciles. Clearing it before refresh resolved left a sub-window where a stale pre-handshake
    // poll-tick GET (issued before the POST resolved, resolving after the clear) could prune the
    // name; keeping the exemption pinned until the 'pulling' GET lands closes it.
    if (mountedRef.current) inFlightPullsRef.current.delete(model.name);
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
            ? "Your instance uses the configured inference endpoint. The default starter endpoint is a local Ollama /v1 on this host. Download the required models to enable querying."
            : state?.mode === "byo"
              ? "Your instance uses the configured OpenAI-compatible inference endpoint."
              : "Inference is misconfigured. Self-host must use your own endpoint, not ConnectAI's hosted gateway."}
        </Typography>
      </Box>

      <WizardNote title="Your inference runs on your own infrastructure">
        All generation and embeddings run on the model you configure here. No prompt or document
        content leaves this instance for ConnectAI&apos;s hosted inference.
      </WizardNote>

      {loadError ? (
        // race-3: a failed load (especially the INITIAL load, which strands the step with no rows
        // and Continue disabled) must offer a way out. The Retry re-runs refresh(); a success clears
        // loadError and renders the models.
        <Alert
          severity="error"
          role="alert"
          action={
            <Button color="inherit" size="small" onClick={() => void refresh()} data-testid="load-retry">
              Retry
            </Button>
          }
        >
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
                ? "Configured endpoint: local Ollama /v1"
                : state.mode === "byo"
                  ? "Configured endpoint: OpenAI-compatible BYO"
                  : "Hosted inference (misconfigured)"}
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
                      // race-4: disable while a pull for THIS model is in flight so a double-click
                      // cannot fire two POSTs (pairs with the race-1 pullingNames reconciliation).
                      disabled={pullingNames.has(m.name)}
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
