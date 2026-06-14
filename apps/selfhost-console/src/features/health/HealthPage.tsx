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

function checkedAtLabel(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleTimeString();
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
    <Box component="section" aria-labelledby="health-title" sx={{ maxWidth: 880 }}>
      <Typography
        component="span"
        sx={{
          display: "block",
          fontFamily: "var(--con-mono)",
          fontSize: 10.5,
          letterSpacing: "0.14em",
          textTransform: "uppercase",
          // Shared `.eyebrow` accent treatment (parity with PageHeader / apps/web).
          color: "var(--accent)",
        }}
      >
        Operate
      </Typography>
      <Box
        sx={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 2,
          mt: 0.5,
          mb: 1.5,
        }}
      >
        <Typography id="health-title" variant="h1">
          Health
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={() => void load()}
          disabled={refreshing}
          data-testid="health-refresh"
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
          mb: 2,
          borderRadius: 1,
          border: "1px solid",
          borderColor: "divider",
          bgcolor: "background.paper",
        }}
      >
        {overall ? (
          <>
            <ComponentStatusBadge state={overall} labelOverride={OVERALL_LABEL[overall]} />
            {report ? (
              <Typography
                sx={{ ml: "auto", fontFamily: "var(--con-mono)", fontSize: 11, color: "text.disabled" }}
              >
                checked {checkedAtLabel(report.checkedAt)}
              </Typography>
            ) : null}
          </>
        ) : (
          <Typography color="text.secondary">Checking component health...</Typography>
        )}
      </Box>

      {error ? (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 2 }}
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

      {report ? (
        <Box
          component="table"
          data-testid="health-table"
          sx={{
            width: "100%",
            borderCollapse: "collapse",
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 1,
            overflow: "hidden",
            "& th, & td": {
              textAlign: "left",
              p: 1.5,
              borderBottom: "1px solid",
              borderColor: "divider",
              verticalAlign: "top",
            },
            "& tr:last-of-type td": { borderBottom: "none" },
          }}
        >
          <Box component="thead">
            <Box component="tr">
              <Box component="th" sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
                Component
              </Box>
              <Box component="th" sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
                Status
              </Box>
              <Box component="th" sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
                Cause
              </Box>
              <Box component="th" sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
                Latency
              </Box>
            </Box>
          </Box>
          <Box component="tbody">
            {report.components.map((c) => (
              <Box component="tr" key={c.component} data-testid={`health-row-${c.component}`}>
                <Box component="td" sx={{ fontWeight: 600, fontSize: 13 }}>
                  {COMPONENT_LABEL[c.component] ?? c.component}
                </Box>
                <Box component="td">
                  <ComponentStatusBadge state={c.status} />
                </Box>
                <Box
                  component="td"
                  data-testid={`health-cause-${c.component}`}
                  sx={{ fontFamily: "var(--con-mono)", fontSize: 12, color: "text.secondary" }}
                >
                  {c.detail}
                </Box>
                <Box
                  component="td"
                  sx={{ fontFamily: "var(--con-mono)", fontSize: 12, color: "text.disabled", whiteSpace: "nowrap" }}
                >
                  {typeof c.latencyMs === "number" ? `${c.latencyMs} ms` : "-"}
                </Box>
              </Box>
            ))}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}
