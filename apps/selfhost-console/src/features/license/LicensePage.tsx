/**
 * LicensePage (CON-34 PR2 / CON-53): the self-host operator's license + entitlement
 * surface. Consumes the CON-51 control-plane endpoints:
 *
 *   - GET  /license         (getLicenseStatus) -> the evaluated state: armed flag,
 *                            status (active|grace|degraded|unlicensed|frozen), the
 *                            load-bearing human banner, tier/expiry/grace, and
 *                            limits-vs-usage (workspaces / seats / connectors).
 *   - POST /license/import   (importLicense) -> paste/upload a signed offline token;
 *                            verify-gated server-side (an unverifiable token is
 *                            rejected with a friendly per-reason message, never
 *                            persisted). On success the response IS the new state, so
 *                            we swap it in with no extra refetch.
 *
 * DORMANT-IN-CLOUD POSTURE (AC): the status read returns `armed:false` in cloud mode
 * AND on a self-host OSS/eval build with no issuer keys bundled (unlicensed-by-design,
 * enforcement off). When unarmed we render an honest dormant notice and HIDE the import
 * affordance + meters: there is nothing to enforce and a paste would only ever reject
 * (untrusted_kid). The license layer is control-plane only, so this page NEVER implies
 * reads are blocked: reading and querying the brain always work, even when `writes` is
 * blocked under degraded/unlicensed/frozen.
 *
 * RACE DISCIPLINE (mirrors HealthPage / SettingsPage, S7/S8 review): a mountedRef guards
 * every async setState, the in-flight fetch is AbortSignal-cancelled on unmount and on a
 * superseding action, and a busy flag is the double-submit guard.
 *
 * NO UXDesigner spec exists for this page yet (licensing was deferred in the original
 * console spec, then revived by CON-34): it is built faithfully to the established
 * console design system (the Swiss-grid "Quiet Instrument" PageHeader + Alert + status
 * token conventions). Flagged to UXDesigner for a copy/layout pass (see CON-53 thread).
 *
 * No em dashes (CLAUDE.md).
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import TextField from "@mui/material/TextField";
import LinearProgress from "@mui/material/LinearProgress";

import PageHeader from "@/components/PageHeader";
import { ApiError } from "@/services/api";
import { getLicenseStatus, importLicense } from "@/services/generated/api-client";
import type { LicenseStatus } from "@/services/generated/api-types";

type LicenseState = NonNullable<LicenseStatus["status"]>;
type Severity = "success" | "warning" | "error" | "info";

// The token card the mockup uses for every section (DESIGN 6.8): hairline border,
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

// A mono uppercase micro-label (detail-cell and meter labels in the mockup).
const microLabelSx = {
  fontFamily: "var(--con-mono)",
  fontSize: 10,
  letterSpacing: "0.06em",
  textTransform: "uppercase" as const,
  color: "var(--fg-subtle)",
} as const;

// The per-severity hue token, used to tint the status banner. --ok-wash exists on the
// app-kit bridge; --warn-wash / --alert-wash do NOT on this branch, so warn/alert tints
// are mixed inline from the base hue (matching ComponentStatusBadge / HealthPage).
const SEVERITY_TONE: Record<Severity, string> = {
  success: "var(--ok)",
  warning: "var(--warn)",
  error: "var(--alert)",
  info: "var(--accent)",
};

// The per-state status token: label + glyph + severity. Accessibility (design-brief
// C-3): NEVER color-only, the badge carries a text label AND a glyph alongside hue, and
// the banner Alert below repeats the human sentence. The five states map to three
// visual severities (active is healthy; grace is the expiring-soon warning; degraded /
// unlicensed / frozen all block NEW WRITES and read as errors).
const STATE_SPEC: Record<LicenseState, { label: string; glyph: string; severity: Severity }> = {
  active: { label: "Active", glyph: "●", severity: "success" },
  grace: { label: "Grace period", glyph: "▲", severity: "warning" },
  degraded: { label: "Degraded", glyph: "✕", severity: "error" },
  unlicensed: { label: "Unlicensed", glyph: "✕", severity: "error" },
  frozen: { label: "Frozen", glyph: "✕", severity: "error" },
};

const SEVERITY_COLOR: Record<Severity, string> = SEVERITY_TONE;

function expiryLabel(iso: string | null): string {
  if (!iso) return "no expiry";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  // Expiry is a calendar date (UTC midnight), not a wall-clock instant. Render it in UTC
  // so an operator west of UTC does not see the previous day (QA off-by-one nit, CON-53).
  return new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** The 5-state status token (text label + glyph + semantic hue, never color-only). */
function LicenseStatusBadge({ state }: { state: LicenseState }) {
  const spec = STATE_SPEC[state];
  return (
    <Box
      component="span"
      data-testid={`license-badge-${state}`}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
        fontFamily: "var(--con-mono)",
        fontSize: 12,
        fontWeight: 600,
        color: SEVERITY_COLOR[spec.severity],
        whiteSpace: "nowrap",
      }}
    >
      <Box aria-hidden component="span" sx={{ fontSize: 11, lineHeight: 1 }}>
        {spec.glyph}
      </Box>
      <Box component="span">{spec.label}</Box>
    </Box>
  );
}

/**
 * One limit-vs-usage meter. A null limit is unmetered (this tier does not cap the
 * resource), shown as "N used / unlimited" with no bar. A present limit renders the
 * "used / max" count plus a determinate bar; at or over the cap the bar turns error so
 * an operator near a limit sees it without reading the number.
 */
function UsageMeter({
  label,
  used,
  limit,
}: {
  label: string;
  used: number;
  limit: number | null;
}) {
  const metered = typeof limit === "number";
  const atLimit = metered && used >= (limit as number);
  const pct = metered && (limit as number) > 0 ? Math.min(100, (used / (limit as number)) * 100) : 0;
  const key = label.toLowerCase();
  // At/over the cap the fill turns alert so a near-limit operator sees it pre-numbers.
  const fill = atLimit ? "var(--alert)" : "var(--accent)";
  return (
    <Box data-testid={`license-meter-${key}`} sx={{ display: "grid", gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
        <Typography component="span" sx={microLabelSx}>
          {label}
        </Typography>
        <Typography
          component="span"
          data-testid={`license-meter-${key}-count`}
          sx={{ fontFamily: "var(--con-mono)", fontSize: 13, color: atLimit ? "var(--alert)" : "var(--fg)" }}
        >
          {metered ? `${used} / ${limit}` : `${used} used`}
          {!metered ? <Box component="span" sx={{ color: "var(--fg-subtle)" }}>{" "}/ unlimited</Box> : null}
        </Typography>
      </Box>
      {metered ? (
        <Box
          role="progressbar"
          aria-label={`${label}: ${used} of ${limit} used`}
          aria-valuenow={used}
          aria-valuemin={0}
          aria-valuemax={limit as number}
          sx={{
            height: 6,
            borderRadius: "999px",
            background: "color-mix(in srgb, var(--fg-subtle) 20%, transparent)",
            overflow: "hidden",
          }}
        >
          <Box sx={{ height: "100%", width: `${pct}%`, background: fill, borderRadius: "999px" }} />
        </Box>
      ) : null}
    </Box>
  );
}

export default function LicensePage() {
  const [state, setState] = useState<LicenseStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Import affordance state.
  const [token, setToken] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState(false);
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
      const data = await getLicenseStatus({ signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setState(data);
      setLoadError(null);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setLoadError(
        err instanceof ApiError
          ? err.message
          : "Could not read the license state. The API may be unreachable.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function doImport() {
    if (busy) return; // double-submit guard
    const trimmed = token.trim();
    setImportError(null);
    setImportSuccess(false);
    if (!trimmed) {
      setImportError("Paste a license token, or choose a license file to upload.");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    try {
      // On success the import response IS the freshly evaluated state, so we swap it in
      // directly with no second GET. The verify gate runs server-side: an unverifiable
      // token throws an ApiError (LICENSE_INVALID) with a friendly per-reason message and
      // is never persisted.
      const next = await importLicense({ token: trimmed }, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setState(next);
      setImportSuccess(true);
      setImportError(null);
      setToken("");
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setImportError(
        err instanceof ApiError
          ? err.message
          : "Could not import the license. The API may be unreachable.",
      );
    } finally {
      if (mountedRef.current && abortRef.current === controller) setBusy(false);
    }
  }

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doImport();
  };

  async function handleFile(ev: ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    // Reset the input so re-choosing the same file fires change again.
    ev.target.value = "";
    if (!file) return;
    try {
      // FileReader (not Blob.text) is the canonical, broadly-supported way to read a
      // local file's text in the browser. We only populate the textarea: the operator
      // still reviews and submits, and verification happens server-side.
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("read failed"));
        reader.readAsText(file);
      });
      if (!mountedRef.current) return;
      setToken(text.trim());
      setImportError(null);
      setImportSuccess(false);
    } catch {
      if (!mountedRef.current) return;
      setImportError("Could not read that file. Paste the license token directly instead.");
    }
  }

  const armed = state?.armed ?? null;
  const status = state?.status ?? null;
  const spec = status ? STATE_SPEC[status] : null;
  const writesBlocked = state?.writes === "block";

  return (
    <Box component="section" aria-labelledby="license-title" sx={{ maxWidth: 760, display: "grid", gap: 2.75 }}>
      <PageHeader
        section="Admin / license"
        title="License"
        titleId="license-title"
        description="Import a signed offline license and review this instance's entitlement state. No phone-home: licenses are verified on-box against the bundled trust bundle."
      />

      {/* Transport failure (the only error path for the read; the status endpoint itself
          never 500s the state). Plain language + retry, never a stack trace (C-5). */}
      {loadError ? (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button color="inherit" size="small" onClick={() => void load()} data-testid="license-retry">
              Retry
            </Button>
          }
        >
          {loadError}
        </Alert>
      ) : null}

      {/* Loading */}
      {!state && !loadError ? (
        <LinearProgress aria-label="Loading license state" data-testid="license-loading" />
      ) : null}

      {/* Dormant: cloud mode, or an unarmed OSS/eval self-host build. Honest notice, no
          import affordance, no meters (a paste would only ever reject). */}
      {state && armed === false ? (
        <Alert severity="info" role="status" data-testid="license-dormant">
          <AlertTitle>License enforcement is not active</AlertTitle>
          This instance runs unlicensed-by-design (open-source / evaluation build): every
          feature is available, with no enforcement and no phone-home. There is nothing to
          import here. Reading and querying your brain are unaffected.
        </Alert>
      ) : null}

      {/* Armed: the full entitlement surface. */}
      {state && armed === true && spec ? (
        <>
          {/* The load-bearing status banner. Not a footnote: it is the primary status
              surface, tinted by state (active=ok, grace=warn, expired/frozen=alert),
              aria-live so a screen reader hears a state change. */}
          <Box
            role="status"
            aria-live="polite"
            data-testid="license-banner"
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1.5,
              flexWrap: "wrap",
              p: "14px 18px",
              borderRadius: "var(--radius-lg)",
              border: "1px solid",
              borderColor: `color-mix(in srgb, ${SEVERITY_TONE[spec.severity]} 32%, transparent)`,
              background:
                spec.severity === "success"
                  ? "var(--ok-wash)"
                  : `color-mix(in srgb, ${SEVERITY_TONE[spec.severity]} 9%, transparent)`,
            }}
          >
            <LicenseStatusBadge state={status as LicenseState} />
            {state?.tier ? (
              <Typography
                component="span"
                sx={{ fontFamily: "var(--con-mono)", fontSize: 12, color: "var(--fg-muted)", whiteSpace: "nowrap" }}
              >
                {state.tier}
              </Typography>
            ) : null}
            {state?.banner ? (
              <Typography
                component="span"
                data-testid="license-banner-text"
                sx={{ ml: { sm: "auto" }, fontFamily: "var(--font-sans)", fontSize: 13, fontWeight: 500, color: "var(--fg)" }}
              >
                {state.banner}
              </Typography>
            ) : null}
          </Box>

          {/* Reads-always-work reassurance whenever writes are paused. The license layer is
              control-plane only; it never gates retrieval. */}
          {writesBlocked ? (
            <Alert severity="info" role="note" data-testid="license-reads-note">
              New writes (connecting sources, ingestion, proposed actions) are paused until a
              valid license is imported. Reading and querying your existing brain are
              unaffected and continue to work normally.
            </Alert>
          ) : null}

          {/* License detail + limit/usage meters. */}
          <Box sx={cardSx}>
            <Typography component="h2" sx={{ ...cardTitleSx, mb: 2.25 }}>
              Entitlement
            </Typography>

            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" },
                gap: 2.25,
                mb: 2.5,
                pb: 2.5,
                borderBottom: "1px solid var(--line)",
              }}
            >
              <DetailCell label="Tier" value={state.tier ?? "(none)"} testid="license-detail-tier" />
              <DetailCell label="Expires" value={expiryLabel(state.expiresAt)} testid="license-detail-expires" />
              <DetailCell
                label="Grace remaining"
                value={status === "grace" ? `${state.graceDaysRemaining} day${state.graceDaysRemaining === 1 ? "" : "s"}` : "-"}
                testid="license-detail-grace"
              />
            </Box>

            {state.usage && state.limits ? (
              <Box data-testid="license-meters" sx={{ display: "grid", gap: 2.25 }}>
                <UsageMeter label="Workspaces" used={state.usage.workspaces} limit={state.limits.max_workspaces} />
                <UsageMeter label="Seats" used={state.usage.seats} limit={state.limits.max_seats} />
                <UsageMeter label="Connectors" used={state.usage.connectors} limit={state.limits.max_connectors} />
              </Box>
            ) : (
              <Typography sx={{ color: "var(--fg-muted)" }} data-testid="license-no-meters">
                Limit and usage detail is unavailable for this license.
              </Typography>
            )}
          </Box>

          {/* Import affordance: paste textarea + file upload. */}
          <Box sx={{ ...cardSx, display: "grid", gap: 1.75 }}>
            <Box>
              <Typography component="h2" sx={{ ...cardTitleSx, mb: 0.5 }}>
                Import a license
              </Typography>
              <Typography sx={{ fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.55 }}>
                Paste your signed license token, or upload the license file your ConnectAI
                contact sent you. It is verified on-box; an unverifiable token is rejected and
                never stored.
              </Typography>
            </Box>

            {importSuccess ? (
              <Alert severity="success" role="status" onClose={() => setImportSuccess(false)} data-testid="license-import-success">
                License imported. The entitlement state above reflects your new license.
              </Alert>
            ) : null}
            {importError ? (
              <Alert severity="error" role="alert" data-testid="license-import-error">
                {importError}
              </Alert>
            ) : null}

            <Box component="form" onSubmit={handleSubmit} data-testid="license-import-form" sx={{ display: "grid", gap: 1.75 }}>
              <TextField
                label="License token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                multiline
                minRows={3}
                maxRows={8}
                fullWidth
                placeholder="v4.public...."
                inputProps={{ "aria-label": "License token", "data-testid": "license-token-input", spellCheck: false, style: { fontFamily: "var(--con-mono)", fontSize: 12 } }}
              />
              <Box sx={{ display: "flex", gap: 1.25, alignItems: "center", flexWrap: "wrap" }}>
                <Button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                  data-testid="license-import-submit"
                  disableRipple
                  sx={{ textTransform: "none" }}
                >
                  {busy ? "Verifying..." : "Import license"}
                </Button>
                <Button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                  data-testid="license-upload-button"
                  disableRipple
                  sx={{ textTransform: "none" }}
                >
                  Upload file
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".lic,.txt,.jwt,.paseto,text/plain"
                  onChange={(e) => void handleFile(e)}
                  hidden
                  data-testid="license-file-input"
                  aria-hidden
                />
              </Box>
            </Box>
          </Box>
        </>
      ) : null}
    </Box>
  );
}

function DetailCell({ label, value, testid }: { label: string; value: string; testid: string }) {
  return (
    <Box sx={{ display: "grid", gap: 0.625 }}>
      <Typography component="span" sx={microLabelSx}>
        {label}
      </Typography>
      <Typography component="span" data-testid={testid} sx={{ fontFamily: "var(--con-mono)", fontSize: 14, color: "var(--fg)" }}>
        {value}
      </Typography>
    </Box>
  );
}
