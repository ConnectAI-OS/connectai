/**
 * ConnectionsPage (M5a): the connect + status surface.
 *
 * Lists the connectable providers (Gmail, Calendar) each with a Connect button.
 *
 * THE CONNECT FLOW (the productionized replacement for scripts/dev/connect-gmail.ts):
 * the button does a TOP-LEVEL BROWSER NAVIGATION (window.location.assign) to the
 * F4 authorize route:
 *
 *     ${API}/oauth/${slug}/authorize?returnTo=${WEB}/connections
 *
 * slugs: Gmail = "gmail", Calendar = "google-calendar" (confirmed in the F4
 * callback's providerShape + OAUTH_CONFIG). This is a real GET navigation (NOT a
 * fetch), so it CANNOT carry the Bearer header; it relies on the httpOnly
 * __session cookie that POST /auth/session set at sign-in (see AuthContext). The
 * api owns the authorize + callback exchange; the SPA does NOT re-implement it
 * and does NOT lift the gmail-live temp-listener.
 *
 * On return, the F4 callback redirects to /connections?oauth=success (or a typed
 * error: state_mismatch, unsupported, missing_config, error). This page reads
 * that param on mount, renders the outcome, then clears it from the URL.
 *
 * UI/AGENT PARITY: connect = the same F4 GET /oauth/:provider/authorize route the
 * agent loop can also drive. There is no UI-only connect path.
 *
 * PRIVACY (BINDING): the status list shows the PROVIDER + STATUS only (from GET
 * /connections), never the mailbox address or a display name.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo, useState } from "react";
import Typography from "@mui/material/Typography";
import Paper from "@mui/material/Paper";
import Button from "@mui/material/Button";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";

import { useAsync } from "@/hooks/useAsync";
import { listConnections } from "@/services/generated/api-client";
import { apiBaseUrl } from "@/services/api";
import { palette } from "@/theme";

// The provider catalog. The slug is the F4 :provider path segment; provider is
// the ExternalProvider enum GET /connections returns.
const PROVIDERS = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail" },
  {
    slug: "google-calendar",
    provider: "GOOGLE_CALENDAR",
    label: "Google Calendar",
  },
] as const;

type OauthOutcome =
  | "success"
  | "state_mismatch"
  | "unsupported"
  | "missing_config"
  | "error";

const OUTCOME_COPY: Record<OauthOutcome, { severity: "success" | "error"; text: string }> = {
  success: {
    severity: "success",
    text: "Connected. CoBrain is now deriving your company brain from this source.",
  },
  state_mismatch: {
    severity: "error",
    text: "The connection could not be verified (state mismatch). Please try connecting again.",
  },
  unsupported: {
    severity: "error",
    text: "That provider is not supported yet.",
  },
  missing_config: {
    severity: "error",
    text: "This connection is not configured on the server yet. Check the OAuth client setup.",
  },
  error: {
    severity: "error",
    text: "Something went wrong completing the connection. Please try again.",
  },
};

// returnTo is a RELATIVE same-origin PATH, never an absolute URL. The server guard
// (safeReturnTo) accepts ONLY a same-origin path and rejects absolute / cross-origin
// / protocol-relative values (open-redirect defense). The api owns the final browser
// redirect: it resolves this validated path against the configured WEB ORIGIN so the
// founder lands back on the SPA (:5173/connections), not on the api origin (:4000).
const RETURN_TO_PATH = "/connections";

function authorizeUrl(slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/authorize?returnTo=${encodeURIComponent(RETURN_TO_PATH)}`;
}

function statusChip(status: string | undefined) {
  if (status === "READY") {
    return { label: "Connected", color: palette.status.active, bg: palette.accent.faint };
  }
  if (status === "ACTION_REQUIRED") {
    return { label: "Action required", color: palette.status.alert, bg: palette.bg.elevated };
  }
  if (status === "PENDING") {
    return { label: "Pending", color: palette.status.stalled, bg: palette.bg.elevated };
  }
  return { label: "Not connected", color: palette.text.tertiary, bg: palette.bg.elevated };
}

export default function ConnectionsPage() {
  const { data, loading, reload } = useAsync(
    (signal) => listConnections({ signal }),
    [],
  );

  const [outcome, setOutcome] = useState<OauthOutcome | null>(null);

  // Read ?oauth=... on mount (the F4 callback redirect), render it, then clear
  // the query param from the URL so a refresh does not re-show the banner. A
  // success outcome triggers a status refetch.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("oauth");
    if (!raw) return;

    const known: OauthOutcome[] = [
      "success",
      "state_mismatch",
      "unsupported",
      "missing_config",
      "error",
    ];
    const resolved: OauthOutcome = (known as string[]).includes(raw)
      ? (raw as OauthOutcome)
      : "error";
    setOutcome(resolved);
    if (resolved === "success") reload();

    // Clear oauth + reason from the URL without a navigation.
    params.delete("oauth");
    params.delete("reason");
    params.delete("provider");
    const next =
      window.location.pathname +
      (params.toString() ? `?${params.toString()}` : "");
    window.history.replaceState({}, "", next);
  }, [reload]);

  const statusByProvider = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of data?.connections ?? []) map.set(c.provider, c.status);
    return map;
  }, [data]);

  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        Connections
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary, mb: 4 }}>
        Connect a source and CoBrain starts deriving your company brain from it.
        Connecting, not configuring: the work happens behind the connect action.
      </Typography>

      {outcome ? (
        <Alert
          severity={OUTCOME_COPY[outcome].severity}
          sx={{ mb: 3 }}
          onClose={() => setOutcome(null)}
          data-testid="oauth-outcome"
        >
          {OUTCOME_COPY[outcome].text}
        </Alert>
      ) : null}

      <Stack spacing={2}>
        {PROVIDERS.map((p) => {
          const status = statusByProvider.get(p.provider);
          const chip = statusChip(status);
          const connected = status === "READY";
          return (
            <Paper
              key={p.slug}
              sx={{
                p: 3,
                display: "flex",
                alignItems: "center",
                gap: 2,
              }}
              data-testid={`connection-${p.slug}`}
            >
              <Box sx={{ flexGrow: 1 }}>
                <Typography variant="h6" sx={{ fontWeight: 600 }}>
                  {p.label}
                </Typography>
                {loading ? (
                  <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 0.5 }}>
                    <CircularProgress size={12} />
                    <Typography variant="body2" sx={{ color: palette.text.tertiary }}>
                      Checking status...
                    </Typography>
                  </Stack>
                ) : (
                  <Chip
                    size="small"
                    label={chip.label}
                    sx={{
                      mt: 0.5,
                      bgcolor: chip.bg,
                      color: chip.color,
                      fontWeight: 600,
                      borderRadius: 1,
                    }}
                  />
                )}
              </Box>
              <Button
                variant={connected ? "outlined" : "contained"}
                data-testid={`connect-${p.slug}`}
                href={authorizeUrl(p.slug)}
                // A real anchor href does a top-level GET navigation, carrying
                // the __session cookie. We also assign explicitly for clarity
                // and to keep the target programmatically assertable in tests.
                onClick={(ev) => {
                  ev.preventDefault();
                  window.location.assign(authorizeUrl(p.slug));
                }}
              >
                {connected ? "Reconnect" : "Connect"}
              </Button>
            </Paper>
          );
        })}
      </Stack>
    </Box>
  );
}
