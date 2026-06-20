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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import LinearProgress from "@mui/material/LinearProgress";
import Alert from "@mui/material/Alert";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import FormControlLabel from "@mui/material/FormControlLabel";
import TextField from "@mui/material/TextField";

import { ApiError } from "@/services/api";
import {
  getSetupInferenceConfig,
  getSetupInferenceModels,
  pullSetupInferenceModel,
  saveSetupInferenceConfig,
} from "@/services/generated/api-client";
import type { SetupInferenceConfig, SetupInferenceModels } from "@/services/generated/api-types";
import WizardNote from "@/features/setup/WizardNote";
import { StepHeader } from "@/features/setup/StepHeader";

const POLL_MS = 1500;
const LOCAL_DEFAULT_ENDPOINT = "http://127.0.0.1:11434/v1";
const LOCAL_DEFAULT_CHAT_MODEL = "qwen3.5:latest";
const LOCAL_DEFAULT_EMBED_MODEL = "mxbai-embed-large";

type ModelItem = SetupInferenceModels["models"][number];
type InferenceProvider = SetupInferenceConfig["provider"];

interface ConfigDraft {
  provider: InferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
  apiKey: string;
  apiKeyConfigured: boolean;
  isDefaultStarterEndpoint: boolean;
}

interface ConfigFieldErrors {
  endpointUrl?: string;
  chatModel?: string;
  embedModel?: string;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized.startsWith("127.")
  );
}

function validateEndpointUrl(provider: InferenceProvider, endpointUrl: string): string | undefined {
  const value = endpointUrl.trim();
  if (!value) return "The endpoint URL is required.";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "Enter a valid URL.";
  }
  if (!/^https?:$/.test(parsed.protocol)) return "Use an http:// or https:// endpoint.";
  if (provider === "byo" && parsed.protocol !== "https:" && !isLoopbackHostname(parsed.hostname)) {
    return "Use HTTPS for non-loopback BYO endpoints.";
  }
  return undefined;
}

function configToDraft(config: SetupInferenceConfig): ConfigDraft {
  return {
    provider: config.provider,
    endpointUrl: config.endpointUrl,
    chatModel: config.chatModel,
    embedModel: config.embedModel,
    apiKey: "",
    apiKeyConfigured: config.apiKeyConfigured,
    isDefaultStarterEndpoint: config.isDefaultStarterEndpoint,
  };
}

function normalizeDraft(draft: ConfigDraft) {
  return {
    provider: draft.provider,
    endpointUrl: draft.endpointUrl.trim(),
    chatModel: draft.chatModel.trim(),
    embedModel: draft.embedModel.trim(),
  };
}

function StatusPill({ status }: { status: ModelItem["status"] }) {
  const label =
    status === "present" ? "Ready" : status === "pulling" ? "Downloading" : "Not downloaded";
  const color =
    status === "present"
      ? "var(--ok)"
      : status === "pulling"
        ? "var(--accent)"
        : "var(--fg-subtle)";
  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
        fontFamily: "var(--font-mono)",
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
  const [draft, setDraft] = useState<ConfigDraft | null>(null);
  const [savedConfig, setSavedConfig] = useState<SetupInferenceConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [configFieldErrors, setConfigFieldErrors] = useState<ConfigFieldErrors>({});
  const [configBusy, setConfigBusy] = useState(false);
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

  const statusReady = Boolean(savedConfig) && state?.ready === true;
  const isDirty = useMemo(() => {
    if (!draft || !savedConfig) return false;
    const normalizedDraft = normalizeDraft(draft);
    return (
      draft.apiKey.trim().length > 0 ||
      normalizedDraft.provider !== savedConfig.provider ||
      normalizedDraft.endpointUrl !== savedConfig.endpointUrl ||
      normalizedDraft.chatModel !== savedConfig.chatModel ||
      normalizedDraft.embedModel !== savedConfig.embedModel
    );
  }, [draft, savedConfig]);

  useEffect(() => {
    onReadyChange(statusReady && !isDirty && !configBusy);
  }, [configBusy, isDirty, onReadyChange, statusReady]);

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
      setPullingNames(
        (prev) =>
          new Set(
            [...prev].filter(
              (n) =>
                inFlightPullsRef.current.has(n) ||
                data.models.find((m) => m.name === n)?.status === "pulling",
            ),
          ),
      );
      return data;
    } catch (err) {
      if (!mountedRef.current) return null;
      const msg = err instanceof ApiError ? err.message : "Could not read inference status.";
      setLoadError(msg);
      return null;
    }
  }, [onReadyChange]);

  const loadConfig = useCallback(async () => {
    try {
      const config = await getSetupInferenceConfig();
      if (!mountedRef.current) return;
      setDraft(configToDraft(config));
      setSavedConfig(config);
      setConfigError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setConfigError(
        err instanceof ApiError ? err.message : "Could not read the inference configuration.",
      );
    }
  }, []);

  // Initial load.
  useEffect(() => {
    void (async () => {
      await loadConfig();
      await refresh();
    })();
  }, [loadConfig, refresh]);

  // race-6: drive the poll lifecycle off a stable boolean so the effect does not tear down and
  // recreate the interval every refresh tick. The interval callback re-reads `refresh` (stable via
  // useCallback), so a stable interval is correct.
  const shouldPoll =
    savedConfig?.provider === "local" &&
    !isDirty &&
    ((state?.models.some((m) => m.status === "pulling") ?? false) || pullingNames.size > 0);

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

  function validateConfig(nextDraft: ConfigDraft): ConfigFieldErrors {
    const errs: ConfigFieldErrors = {};
    errs.endpointUrl = validateEndpointUrl(nextDraft.provider, nextDraft.endpointUrl);
    if (!nextDraft.chatModel.trim()) errs.chatModel = "The chat model is required.";
    if (!nextDraft.embedModel.trim()) errs.embedModel = "The embedding model is required.";
    return errs;
  }

  async function handleSaveConfig() {
    if (!draft) return;
    setSaveError(null);
    const errs = validateConfig(draft);
    setConfigFieldErrors(errs);
    if (Object.values(errs).some(Boolean)) return;

    setConfigBusy(true);
    try {
      const body = {
        provider: draft.provider,
        endpointUrl: draft.endpointUrl.trim(),
        chatModel: draft.chatModel.trim(),
        embedModel: draft.embedModel.trim(),
        ...(draft.provider === "byo" && draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      } as const;
      const config = await saveSetupInferenceConfig(body);
      if (!mountedRef.current) return;
      setSavedConfig(config);
      setDraft(configToDraft(config));
      setConfigFieldErrors({});
      await refresh();
    } catch (err) {
      if (!mountedRef.current) return;
      setSaveError(
        err instanceof ApiError ? err.message : "Could not save the inference configuration.",
      );
    } finally {
      if (mountedRef.current) setConfigBusy(false);
    }
  }

  if (!draft && !configError) {
    return (
      <Box sx={{ display: "grid", gap: 2 }}>
        <StepHeader title="Confirm inference">Loading your inference configuration...</StepHeader>
        <LinearProgress aria-label="Loading inference status" />
      </Box>
    );
  }

  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      <StepHeader title="Confirm inference">
        Generation and embeddings run on the model you configure here. No prompt or document content
        leaves this box for ConnectAI&apos;s hosted inference.
      </StepHeader>

      <WizardNote title="Your inference runs on your own infrastructure">
        All generation and embeddings run on the model you configure here. No prompt or document
        content leaves this instance for ConnectAI&apos;s hosted inference.
      </WizardNote>

      {configError ? (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => void loadConfig()}
              data-testid="config-retry"
            >
              Retry
            </Button>
          }
        >
          {configError}
        </Alert>
      ) : null}
      {saveError ? (
        <Alert severity="error" role="alert">
          {saveError}
        </Alert>
      ) : null}
      {loadError ? (
        // race-3: a failed load (especially the INITIAL load, which strands the step with no rows
        // and Continue disabled) must offer a way out. The Retry re-runs refresh(); a success clears
        // loadError and renders the models.
        <Alert
          severity="error"
          role="alert"
          action={
            <Button
              color="inherit"
              size="small"
              onClick={() => void refresh()}
              data-testid="load-retry"
            >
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

      {draft ? (
        <Box
          sx={{
            border: "1px solid var(--line)",
            borderRadius: "var(--radius-md)",
            background: "var(--panel)",
            p: 2,
            display: "grid",
            gap: 2,
          }}
        >
          <RadioGroup
            aria-label="Inference provider"
            value={draft.provider}
            onChange={(event) => {
              const provider = event.target.value as InferenceProvider;
              setDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      provider,
                      endpointUrl:
                        provider === "local" && !prev.endpointUrl.trim()
                          ? LOCAL_DEFAULT_ENDPOINT
                          : prev.endpointUrl,
                      chatModel:
                        provider === "local" && !prev.chatModel.trim()
                          ? LOCAL_DEFAULT_CHAT_MODEL
                          : prev.chatModel,
                      embedModel:
                        provider === "local" && !prev.embedModel.trim()
                          ? LOCAL_DEFAULT_EMBED_MODEL
                          : prev.embedModel,
                      apiKey: provider === "local" ? "" : prev.apiKey,
                    }
                  : prev,
              );
            }}
          >
            <FormControlLabel value="local" control={<Radio />} label="Starter local Ollama" />
            <FormControlLabel value="byo" control={<Radio />} label="OpenAI-compatible endpoint" />
          </RadioGroup>

          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { md: "1fr 1fr" } }}>
            <TextField
              label="Endpoint URL"
              value={draft.endpointUrl}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, endpointUrl: event.target.value } : prev))
              }
              error={Boolean(configFieldErrors.endpointUrl)}
              helperText={
                configFieldErrors.endpointUrl ??
                (draft.provider === "local"
                  ? "Default starter endpoint: local Ollama /v1 on this host."
                  : "Use your OpenAI-compatible HTTPS endpoint.")
              }
              fullWidth
              size="small"
              inputProps={{ "aria-label": "Endpoint URL", className: "con-mono" }}
            />
            <TextField
              label="API key"
              type="password"
              value={draft.apiKey}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, apiKey: event.target.value } : prev))
              }
              helperText={
                draft.provider === "local"
                  ? "Not used for the local Ollama starter path."
                  : draft.apiKeyConfigured
                    ? "Stored in the vault already. Enter a new key only if you want to replace it."
                    : "Optional if your endpoint accepts anonymous calls; otherwise paste the key now."
              }
              fullWidth
              size="small"
              disabled={draft.provider === "local"}
              inputProps={{ "aria-label": "API key" }}
            />
            <TextField
              label="Chat model"
              value={draft.chatModel}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, chatModel: event.target.value } : prev))
              }
              error={Boolean(configFieldErrors.chatModel)}
              helperText={configFieldErrors.chatModel}
              fullWidth
              size="small"
              inputProps={{ "aria-label": "Chat model", className: "con-mono" }}
            />
            <TextField
              label="Embedding model"
              value={draft.embedModel}
              onChange={(event) =>
                setDraft((prev) => (prev ? { ...prev, embedModel: event.target.value } : prev))
              }
              error={Boolean(configFieldErrors.embedModel)}
              helperText={configFieldErrors.embedModel}
              fullWidth
              size="small"
              inputProps={{ "aria-label": "Embedding model", className: "con-mono" }}
            />
          </Box>

          {draft.provider === "byo" ? (
            <Box
              sx={{
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-md)",
                background: "var(--panel-sunken)",
                p: "12px 14px",
                display: "grid",
                gap: "4px",
              }}
            >
              <Box
                component="span"
                sx={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}
              >
                BYO_INFERENCE_BASE_URL
              </Box>
              <Box
                component="span"
                sx={{
                  fontFamily: "var(--font-sans)",
                  fontSize: 12.5,
                  color: "var(--fg-subtle)",
                  lineHeight: 1.5,
                }}
              >
                An OpenAI-compatible URL you host. The embed model must emit 1024-dim vectors.
              </Box>
            </Box>
          ) : null}

          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 2,
              flexWrap: "wrap",
            }}
          >
            <Typography
              sx={{ fontFamily: "var(--font-sans)", fontSize: 13, color: "var(--fg-muted)" }}
            >
              {isDirty
                ? "Save these settings to re-check readiness."
                : "The saved settings below are the values this console will use."}
            </Typography>
            <Button
              variant="outlined"
              onClick={() => void handleSaveConfig()}
              disabled={configBusy || !isDirty}
              data-testid="save-inference-config"
            >
              {configBusy ? "Saving..." : "Save and check"}
            </Button>
          </Box>
        </Box>
      ) : null}

      {state && savedConfig && !isDirty ? (
        <Box
          sx={{
            border: "1px solid var(--line)",
            borderRadius: "var(--radius-md)",
            background: "var(--panel)",
            p: 2,
            display: "grid",
            gap: 0.5,
          }}
        >
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <Typography
              sx={{
                fontFamily: "var(--font-sans)",
                fontSize: 13,
                fontWeight: 600,
                color: "var(--fg)",
              }}
            >
              {state.mode === "local"
                ? "Configured endpoint: local Ollama /v1"
                : state.mode === "byo"
                  ? "Configured endpoint: OpenAI-compatible BYO"
                  : "Hosted inference (misconfigured)"}
            </Typography>
            <Box
              component="span"
              sx={{
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                color: state.reachable ? "var(--ok)" : "var(--warn)",
              }}
            >
              {state.reachable ? "reachable" : "unreachable"}
            </Box>
          </Box>
          {state.detail ? (
            <Typography
              sx={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}
            >
              {state.detail}
            </Typography>
          ) : null}
        </Box>
      ) : null}

      {state?.mode === "local" && savedConfig && !isDirty ? (
        <Box sx={{ display: "grid", gap: 1.5 }}>
          <Typography
            sx={{
              fontFamily: "var(--font-mono)",
              fontSize: 10,
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: "var(--fg-muted)",
            }}
          >
            Required models
          </Typography>
          {state.models.map((m) => (
            <Box
              key={m.name}
              data-testid={`model-row-${m.role}`}
              sx={{
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-md)",
                background: "var(--panel)",
                p: 2,
                display: "grid",
                gap: 1,
              }}
            >
              <Box
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 2,
                }}
              >
                <Box sx={{ display: "grid" }}>
                  <Typography
                    sx={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 13,
                      fontWeight: 600,
                      color: "var(--fg)",
                    }}
                  >
                    {m.name}
                  </Typography>
                  <Typography
                    sx={{
                      fontFamily: "var(--font-sans)",
                      fontSize: 10,
                      letterSpacing: "0.08em",
                      textTransform: "uppercase",
                      color: "var(--fg-subtle)",
                    }}
                  >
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
                  <Typography
                    sx={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--fg-muted)" }}
                  >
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
          borderRadius: "var(--radius-md)",
          border: "1px solid",
          borderColor: state?.ready && !isDirty ? "var(--ok)" : "var(--line)",
          bgcolor: state?.ready && !isDirty ? "var(--ok-wash)" : "var(--panel-sunken)",
          color: state?.ready && !isDirty ? "var(--ok)" : "var(--fg-muted)",
        }}
      >
        <Box aria-hidden sx={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>
          {statusReady && !isDirty ? "✓" : "•"}
        </Box>
        <Typography sx={{ fontFamily: "var(--font-sans)", fontSize: 13, fontWeight: 600 }}>
          {isDirty
            ? "Save the inference settings to continue"
            : statusReady
              ? "Ready to query"
              : state?.mode === "local"
                ? "Not ready: required models are still downloading"
                : "Not ready: check the configured endpoint details above"}
        </Typography>
      </Box>
    </Box>
  );
}
