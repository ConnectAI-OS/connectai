/**
 * HealthPage (S8, TASK-10; REQ-U2/S2/W3, AC-4): the "it's alive" operator
 * confirmation (design-brief moment 3). Consumes GET /health/components
 * (getComponentHealth), which ALWAYS returns 200: a failing dependency is reported
 * as a `down` component with a named `detail` cause, never a 500. So this page
 * renders the report; a transport failure (the whole request rejects) is the only
 * error path and shows a plain-language retry, never a stack trace (C-5).
 *
 * Per-component rows (database / migrations / vault / inference / connectors) each
 * render THREE distinct states ok/degraded/down via ComponentStatusBadge (label +
 * glyph + color, NOT color-only, design-brief accessibility), the named cause
 * (monospace), and latency. An overall banner reflects the worst component. Killing
 * a dependency flips its row to down with the named cause within seconds (AC-4),
 * surfaced by a light auto-poll plus a manual Refresh.
 *
 * RACE DISCIPLINE (S7 review): a single stable interval drives the poll (set up
 * once, torn down on unmount); a mountedRef guards every async setState; the
 * in-flight fetch is AbortSignal-cancelled on unmount and on a manual refetch so a
 * late resolve cannot setState after unmount or clobber a newer result. An
 * aria-live region announces the overall status on change.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";
import LinearProgress from "@mui/material/LinearProgress";

import { ApiError } from "@/services/api";
import { getComponentHealth } from "@/services/generated/api-client";
import type { ComponentsHealth } from "@/services/generated/api-types";
import ComponentStatusBadge, { type HealthState } from "@/features/health/ComponentStatusBadge";

const POLL_MS = 5000;

const COMPONENT_LABEL: Record<string, string> = {
  database: "Database",
  migrations: "Migrations",
  vault: "Vault",
  inference: "Inference",
  connectors: "Connectors",
};

const OVERALL_LABEL: Record<HealthState, string> = {
  ok: "All systems operational",
  degraded: "Degraded: one or more components need attention",
  down: "Down: a core dependency is unavailable",
};

const OVERALL_TONE: Record<HealthState, string> = {
  ok: "var(--ok)",
  degraded: "var(--warn)",
  down: "var(--alert)",
};

function checkedAtLabel(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleTimeString();
}

// The "empty brain" CTA shows when nothing is connected yet. This reads the same
// /health/components report (no extra endpoint call): the connectors component
// reports "no connectors configured" or "no connectors connected (...)" when the
// substrate has no source feeding it. Both detail strings start with "no connectors".
function brainIsEmpty(report: ComponentsHealth | null): boolean {
  if (!report) return false;
  const connectors = report.components.find((c) => c.component === "connectors");
  return Boolean(connectors && /^no connectors\b/i.test(connectors.detail));
}

export default function HealthPage() {
  const [report, setReport] = useState<ComponentsHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    // Cancel any in-flight request so a slow earlier fetch cannot clobber a newer
    // result (and cannot setState after unmount).
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRefreshing(true);
    try {
      const data = await getComponentHealth({ signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setReport(data);
      setError(null);
    } catch (err) {
      // An aborted fetch (unmount / superseded) is not a user-facing error.
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not read the health report. The API may be unreachable.",
      );
    } finally {
      if (mountedRef.current && abortRef.current === controller) setRefreshing(false);
    }
  }, []);

  // Initial load + a single stable auto-poll. The interval is created once and torn
  // down on unmount (it re-reads the stable `load`), so it never recreates per tick.
  useEffect(() => {
    void load();
    if (pollRef.current === null) {
      pollRef.current = setInterval(() => void load(), POLL_MS);
    }
    return () => {
      if (pollRef.current !== null) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [load]);

  const overall: HealthState | null = report ? report.status : null;

  return (
    <Box component="section" aria-labelledby="health-title" sx={{ maxWidth: 860, display: "grid", gap: 2.75 }}>
      {/* Header: mono "It's alive" eyebrow, serif "Health" h1, Refresh action. */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.75 }}>
        <Box sx={{ minWidth: 0 }}>
          <Box component="span" className="eyebrow">
            It's alive
          </Box>
          <Typography
            id="health-title"
            sx={{
              fontFamily: "var(--font-serif)",
              fontWeight: 500,
              fontSize: 32,
              lineHeight: 1.1,
              letterSpacing: "-0.02em",
              color: "var(--fg-strong)",
              m: "2px 0 0",
            }}
          >
            Health
          </Typography>
        </Box>
        <Button
          className="btn btn-secondary"
          onClick={() => void load()}
          disabled={refreshing}
          data-testid="health-refresh"
          disableRipple
          sx={{ ml: "auto", textTransform: "none", minWidth: 0 }}
        >
          {refreshing ? "Refreshing..." : "Refresh"}
        </Button>
      </Box>

      {/* Overall status banner. aria-live announces a status change to a screen reader. */}
      <Box
        role="status"
        aria-live="polite"
        data-testid="health-overall"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          p: 1.5,
          borderRadius: "var(--radius-lg)",
          border: "1px solid",
          borderColor: overall
            ? `color-mix(in srgb, ${OVERALL_TONE[overall]} 32%, transparent)`
            : "var(--line)",
          background: overall
            ? `color-mix(in srgb, ${OVERALL_TONE[overall]} 9%, transparent)`
            : "var(--panel)",
        }}
      >
        {overall ? (
          <>
            <ComponentStatusBadge state={overall} labelOverride={OVERALL_LABEL[overall]} />
            {report ? (
              <Typography
                sx={{ ml: "auto", fontFamily: "var(--con-mono)", fontSize: 11, color: "var(--fg-subtle)" }}
              >
                checked {checkedAtLabel(report.checkedAt)}
              </Typography>
            ) : null}
          </>
        ) : (
          <Typography sx={{ color: "var(--fg-muted)" }}>Checking component health...</Typography>
        )}
      </Box>

      {error ? (
        <Alert
          severity="error"
          role="alert"
          action={
            <Button color="inherit" size="small" onClick={() => void load()} data-testid="health-retry">
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      ) : null}

      {!report && !error ? <LinearProgress aria-label="Loading component health" /> : null}

      {/* Component table: one row per component (database, migrations, vault,
          inference, connectors) with a token-styled status pill, named cause, and
          latency. Rendered as a CSS grid in a card for mockup parity. */}
      {report ? (
        <Box
          data-testid="health-table"
          sx={{
            border: "1px solid var(--line)",
            borderRadius: "var(--radius-lg)",
            overflow: "hidden",
            boxShadow: "var(--shadow-card)",
            background: "var(--panel)",
          }}
        >
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "1.1fr 0.9fr 1.4fr auto",
              gap: 2,
              p: "11px 20px",
              background: "var(--panel-sunken)",
              borderBottom: "1px solid var(--line)",
              "& > span": {
                fontFamily: "var(--con-mono)",
                fontSize: 10,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "var(--fg-subtle)",
              },
            }}
          >
            <Box component="span">Component</Box>
            <Box component="span">Status</Box>
            <Box component="span">Cause</Box>
            <Box component="span" sx={{ textAlign: "right" }}>
              Latency
            </Box>
          </Box>
          {report.components.map((c) => (
            <Box
              key={c.component}
              data-testid={`health-row-${c.component}`}
              sx={{
                display: "grid",
                gridTemplateColumns: "1.1fr 0.9fr 1.4fr auto",
                gap: 2,
                alignItems: "center",
                p: "14px 20px",
                borderBottom: "1px solid var(--line-subtle)",
                "&:last-of-type": { borderBottom: "none" },
              }}
            >
              <Box component="span" sx={{ fontSize: 14, fontWeight: 600, color: "var(--fg)" }}>
                {COMPONENT_LABEL[c.component] ?? c.component}
              </Box>
              <Box component="span">
                <ComponentStatusBadge state={c.status} />
              </Box>
              <Box
                component="span"
                data-testid={`health-cause-${c.component}`}
                sx={{ fontFamily: "var(--con-mono)", fontSize: 12, color: "var(--fg-muted)" }}
              >
                {c.detail}
              </Box>
              <Box
                component="span"
                sx={{
                  fontFamily: "var(--con-mono)",
                  fontSize: 12,
                  color: "var(--fg-subtle)",
                  textAlign: "right",
                  whiteSpace: "nowrap",
                }}
              >
                {typeof c.latencyMs === "number" ? `${c.latencyMs} ms` : "-"}
              </Box>
            </Box>
          ))}
        </Box>
      ) : null}

      {/* Empty-brain CTA: shown when nothing is connected yet, linking to Connections. */}
      {brainIsEmpty(report) ? (
        <Box
          data-testid="health-empty-brain"
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 2.5,
            p: "22px 24px",
            border: "1px dashed var(--line-strong)",
            borderRadius: "var(--radius-lg)",
            background: "var(--accent-faint)",
          }}
        >
          <Box>
            <Box component="span" sx={{ fontSize: 15, fontWeight: 600, color: "var(--fg)" }}>
              Your brain is empty, give it something to know.
            </Box>
            <Typography sx={{ fontSize: 13, color: "var(--fg-muted)", m: "5px 0 0" }}>
              Connect a tool you already use. Connecting is how the brain gets seeded.
            </Typography>
          </Box>
          <Button
            component={RouterLink}
            to="/connections"
            className="btn btn-primary"
            data-testid="health-connect-cta"
            disableRipple
            sx={{ textTransform: "none", whiteSpace: "nowrap", flex: "none" }}
          >
            Connect a source &rarr;
          </Button>
        </Box>
      ) : null}
    </Box>
  );
}
