/**
 * LicensePage (CON-34 PR2; design §5.3 / §7): the operator surface for the
 * self-host license. It shows the current tier / state / expiry / limits, the
 * prominent GRACE/DEGRADED banner, and the offline import control (paste or upload
 * a signed token -> verify against the bundled trust bundle server-side -> persist
 * -> re-evaluate). A fresh box lands here UNLICENSED with an import CTA and is
 * never hard-stopped: the operator can stand the box up, reach this page, import a
 * license, and transition to ACTIVE.
 *
 * The load-bearing guarantee (state machine): reads NEVER stop. This page only
 * surfaces state and imports; the write-gate enforcement is CON-34 PR3.
 *
 * RACE DISCIPLINE (mirrors HealthPage): a mountedRef guards every async setState
 * and the in-flight fetch is AbortSignal-cancelled on unmount, so a late resolve
 * cannot setState after unmount.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Chip from "@mui/material/Chip";
import Stack from "@mui/material/Stack";
import Divider from "@mui/material/Divider";
import LinearProgress from "@mui/material/LinearProgress";

import PageHeader from "@/components/PageHeader";
import { ApiError } from "@/services/api";
import { getLicenseState, importLicense, type LicenseState } from "@/services/license";
import { statusSeverity, statusLabel, shouldBanner, expiryLabel } from "@/features/license/license-display";

const monoLabel = {
  fontFamily: "var(--con-mono)",
  fontSize: 11,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: "text.secondary",
} as const;

function Field({ label, value }: { label: string; value: string }) {
  return (
    <Box>
      <Typography sx={{ ...monoLabel, mb: 0.25, display: "block" }}>{label}</Typography>
      <Typography variant="body2" sx={{ fontFamily: "var(--con-mono)" }}>
        {value}
      </Typography>
    </Box>
  );
}

export default function LicensePage() {
  const [state, setState] = useState<LicenseState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importedOk, setImportedOk] = useState(false);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const data = await getLicenseState(controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      setState(data);
      setLoadError(null);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : "Could not load license state.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onFile = useCallback(async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    if (!mountedRef.current) return;
    setToken(text.trim());
    setImportError(null);
    setImportedOk(false);
  }, []);

  const onImport = useCallback(async () => {
    const trimmed = token.trim();
    if (!trimmed) {
      setImportError("Paste or upload a signed license token first.");
      return;
    }
    setImporting(true);
    setImportError(null);
    setImportedOk(false);
    try {
      const next = await importLicense(trimmed);
      if (!mountedRef.current) return;
      setState(next);
      setImportedOk(true);
      setToken("");
    } catch (err) {
      if (!mountedRef.current) return;
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not import the license token.";
      setImportError(message);
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }, [token]);

  const nowMs = Date.now();

  return (
    <Box component="section" aria-labelledby="license-title" sx={{ maxWidth: 880 }}>
      <PageHeader
        title="License"
        titleId="license-title"
        description="Your self-host license is a signed, offline-validated token. It gates new connections and ingestion, never your reads: queries and the MCP server keep working even when it lapses. Import a renewed token here to clear a grace or read-only state."
      />

      {loadError ? (
        <Alert severity="error" sx={{ mb: 3 }} data-testid="license-load-error">
          {loadError}
          <Button size="small" onClick={() => void load()} sx={{ ml: 1 }}>
            Retry
          </Button>
        </Alert>
      ) : null}

      {!state && !loadError ? <LinearProgress sx={{ mb: 3 }} aria-label="Loading license" /> : null}

      {state ? (
        <>
          {shouldBanner(state.status) && state.banner ? (
            <Alert severity={statusSeverity(state.status)} sx={{ mb: 3 }} data-testid="license-banner">
              <AlertTitle>{statusLabel(state.status)}</AlertTitle>
              {state.banner}
            </Alert>
          ) : null}

          <Paper variant="outlined" sx={{ p: 2.5, mb: 3 }} data-testid="license-state">
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
              <Typography variant="h6" sx={{ fontSize: 15 }}>
                Status
              </Typography>
              <Chip
                size="small"
                color={statusSeverity(state.status)}
                label={statusLabel(state.status)}
                data-testid="license-status-chip"
              />
              {state.writes === "block" ? (
                <Chip size="small" variant="outlined" label="New writes paused" />
              ) : null}
            </Stack>

            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr 1fr" },
                gap: 2,
              }}
            >
              <Field label="Tier" value={state.tier ?? "none"} />
              <Field label="Expiry" value={expiryLabel(state.expiresAt, nowMs) ?? "n/a"} />
              <Field
                label="Grace remaining"
                value={state.status === "grace" ? `${state.graceDaysRemaining} days` : "n/a"}
              />
              {state.limits ? (
                <>
                  <Field label="Max workspaces" value={String(state.limits.max_workspaces)} />
                  <Field label="Max seats" value={String(state.limits.max_seats)} />
                  <Field label="Max connectors" value={String(state.limits.max_connectors)} />
                </>
              ) : null}
            </Box>

            {state.features && state.features.length > 0 ? (
              <>
                <Divider sx={{ my: 2 }} />
                <Typography sx={{ ...monoLabel, mb: 1, display: "block" }}>Features</Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                  {state.features.map((f) => (
                    <Chip key={f} size="small" variant="outlined" label={f} />
                  ))}
                </Stack>
              </>
            ) : null}
          </Paper>

          <Paper variant="outlined" sx={{ p: 2.5 }}>
            <Typography variant="h6" sx={{ fontSize: 15, mb: 1 }}>
              Import a license
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Paste your signed license token, or upload the file ConnectAI sent you. It is verified
              against this instance's trust keys before anything is saved.
            </Typography>

            {importedOk ? (
              <Alert severity="success" sx={{ mb: 2 }} data-testid="license-import-ok">
                License imported. The state above is up to date.
              </Alert>
            ) : null}
            {importError ? (
              <Alert severity="error" sx={{ mb: 2 }} data-testid="license-import-error">
                {importError}
              </Alert>
            ) : null}

            <TextField
              label="License token"
              placeholder="v4.public...."
              multiline
              minRows={3}
              fullWidth
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setImportError(null);
                setImportedOk(false);
              }}
              inputProps={{ "data-testid": "license-token-input", style: { fontFamily: "var(--con-mono)", fontSize: 12 } }}
              sx={{ mb: 2 }}
            />

            <Stack direction="row" spacing={1.5} alignItems="center">
              <Button
                variant="contained"
                onClick={() => void onImport()}
                disabled={importing}
                data-testid="license-import-button"
              >
                {importing ? "Verifying..." : "Import license"}
              </Button>
              <Button variant="outlined" component="label" disabled={importing}>
                Upload file
                <input
                  hidden
                  type="file"
                  accept=".txt,.paseto,.license,text/plain"
                  data-testid="license-file-input"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              </Button>
            </Stack>
          </Paper>
        </>
      ) : null}
    </Box>
  );
}
