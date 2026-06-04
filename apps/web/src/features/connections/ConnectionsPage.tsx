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
import CircularProgress from "@mui/material/CircularProgress";
import TextField from "@mui/material/TextField";

import { useAsync } from "@/hooks/useAsync";
import { listConnections, connectGranola } from "@/services/generated/api-client";
import type { Connections } from "@/services/generated/api-types";
import { apiBaseUrl } from "@/services/api";
import { palette } from "@/theme";
import ConnectionHealth from "@/features/connections/ConnectionHealth";

// The provider catalog. The slug is the F4 :provider path segment; provider is
// the ExternalProvider enum GET /connections returns. mechanism distinguishes the
// connect affordance: "oauth" providers redirect to the F4 authorize route;
// "key" providers (Granola) take a pasted API key submitted to a POST route.
const PROVIDERS = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", mechanism: "oauth" },
  {
    slug: "google-calendar",
    provider: "GOOGLE_CALENDAR",
    label: "Google Calendar",
    mechanism: "oauth",
  },
  { slug: "granola", provider: "GRANOLA", label: "Granola", mechanism: "key" },
  { slug: "slack", provider: "SLACK", label: "Slack", mechanism: "oauth" },
  { slug: "notion", provider: "NOTION", label: "Notion", mechanism: "oauth" },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", mechanism: "oauth" },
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
    text: "Connected. ConnectAI is now deriving your company brain from this source.",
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

type ConnectionRow = Connections["connections"][number];

// Granola connect is a pasted grn_ key (no OAuth redirect). The key is submitted to
// POST /connections/granola; on success the page refetches the status. The key is
// request-only: never stored client-side, never echoed back by the server.
function GranolaKeyConnect({ onConnected }: { onConnected: () => void }) {
  const [apiKey, setApiKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const key = apiKey.trim();
    if (key.length === 0) {
      setError("Paste your Granola API key first.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await connectGranola({ apiKey: key });
      setApiKey("");
      onConnected();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not connect Granola. Check the key and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Stack direction="row" alignItems="flex-start" gap={1} sx={{ maxWidth: 480 }}>
      <TextField
        type="password"
        size="small"
        label="Granola API key"
        placeholder="grn_..."
        value={apiKey}
        onChange={(ev) => setApiKey(ev.target.value)}
        disabled={submitting}
        error={Boolean(error)}
        helperText={
          error ??
          "Generate a key in the Granola desktop app: Settings, Connectors, API keys."
        }
        sx={{ flexGrow: 1 }}
        data-testid="granola-key-input"
        onKeyDown={(ev) => {
          if (ev.key === "Enter") void submit();
        }}
      />
      <Button
        variant="contained"
        onClick={() => void submit()}
        disabled={submitting}
        data-testid="connect-granola"
        sx={{ mt: 0.5 }}
      >
        {submitting ? "Connecting..." : "Connect"}
      </Button>
    </Stack>
  );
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

  const rowByProvider = useMemo(() => {
    const map = new Map<string, ConnectionRow>();
    for (const c of data?.connections ?? []) map.set(c.provider, c);
    return map;
  }, [data]);

  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        Connections
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary, mb: 4 }}>
        Connect a source and ConnectAI starts deriving your company brain from it.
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
          const row = rowByProvider.get(p.provider);
          const connected = row?.status === "READY";
          return (
            <Paper key={p.slug} sx={{ p: 3 }} data-testid={`connection-${p.slug}`}>
              <Stack direction="row" alignItems="center" gap={2}>
                <Box sx={{ flexGrow: 1 }}>
                  <Typography variant="h6" sx={{ fontWeight: 600 }}>
                    {p.label}
                  </Typography>
                </Box>
                {!connected ? (
                  p.mechanism === "key" ? (
                    <GranolaKeyConnect onConnected={reload} />
                  ) : row?.status !== "ACTION_REQUIRED" ? (
                    <Button
                      variant="contained"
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
                      Connect
                    </Button>
                  ) : null
                ) : null}
              </Stack>
              {loading ? (
                <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 1.5 }}>
                  <CircularProgress size={12} />
                  <Typography variant="body2" sx={{ color: palette.text.tertiary }}>
                    Checking status...
                  </Typography>
                </Stack>
              ) : row ? (
                // Full per-provider health: the status-token pill + lastSyncedAt +
                // the Reconnect button on ACTION_REQUIRED (never stale-as-current).
                <Box sx={{ mt: 1.5 }}>
                  <ConnectionHealth
                    row={row}
                    onDisconnected={reload}
                    suppressReconnect={p.mechanism === "key"}
                  />
                </Box>
              ) : (
                <Typography variant="body2" sx={{ color: palette.text.tertiary, mt: 1.5 }}>
                  Not connected.
                </Typography>
              )}
            </Paper>
          );
        })}
      </Stack>
    </Box>
  );
}
