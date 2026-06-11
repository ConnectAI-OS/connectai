/**
 * ConnectionsPage (S8, TASK-9; REQ-U3/E2/E3/E4/S3/W2, AC-3): the connect-everything
 * surface (design-brief moment 2). Lists the connector roster with each one's state
 * and hand-holds the per-connector add: the EXACT OAuth redirect URL to register,
 * the OAuth connect, a credential/verify result (green / red mismatch), disconnect,
 * and a sync trigger.
 *
 * THE CONNECT FLOW (REQ-E2/E3): for an OAuth connector the "Add" panel shows the
 * exact callback URL the operator pastes into the provider console, derived as
 *   ${apiBase}/oauth/${slug}/callback
 * (apiBase = the console's configured API origin; this is the redirect_uri the F4
 * authorize route byte-matches, so a wrong character fails opaquely today). Copyable,
 * monospace. Clicking Connect does a TOP-LEVEL browser navigation to
 *   ${apiBase}/oauth/${slug}/authorize?returnTo=/connections
 * which carries the httpOnly __session cookie (a fetch could not). The F4 authorize +
 * callback own the exchange; the console does NOT re-implement it. On return the F4
 * callback redirects to ${WEB_ORIGIN}/connections?oauth=<outcome> (in self-host
 * WEB_ORIGIN is this console origin), which this page reads on mount, renders, then
 * clears. A `success` reloads the list (status reflects connected); a typed error
 * names the cause, and a redirect-mismatch (state_mismatch / missing_config) shows
 * the EXPECTED callback URL (REQ-W2).
 *
 * NON-OAuth affordances reuse the existing generated calls: Granola pastes a grn_
 * key (connectGranola), GitHub an installation id (connectGitHub), Discord a bot
 * token (connectDiscord). These show NO redirect URL (not OAuth).
 *
 * DISCONNECT (REQ-U3) + the connected-row status PILL reuse @connectai/ui
 * ConnectionHealth, which disconnects via the injected UiApiClient
 * (DELETE /connections/:provider) and reloads on success.
 *
 * RACE DISCIPLINE (S7 review): a mountedRef + AbortController guard the list fetch; the
 * "Syncing..." label is tied to the reload promise resolving (mountedRef + current-
 * provider guarded), not a flat cosmetic timer decoupled from the actual fetch.
 *
 * PRIVACY (BINDING): the list shows provider + status only (from GET /connections),
 * never a mailbox address or display name.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Alert from "@mui/material/Alert";
import Collapse from "@mui/material/Collapse";
import LinearProgress from "@mui/material/LinearProgress";

import { ConnectionHealth, type ConnectionRow as UiConnectionRow } from "@connectai/ui";

import { ApiError, apiBaseUrl } from "@/services/api";
import {
  listConnections,
  connectGranola,
  connectGitHub,
  connectDiscord,
} from "@/services/generated/api-client";
import type { Connections } from "@/services/generated/api-types";

type Provider = Connections["connections"][number]["provider"];
type Status = Connections["connections"][number]["status"];
type ConnectionRow = Connections["connections"][number];

type Mechanism = "oauth" | "key" | "installation" | "token";

// The connector roster. slug = the F4 :provider path segment; provider = the
// ExternalProvider enum GET /connections returns. mechanism selects the add
// affordance: oauth -> the authorize navigation + the exact redirect URL panel;
// key/installation/token -> the existing paste forms (no redirect URL).
const PROVIDERS: ReadonlyArray<{
  slug: string;
  provider: Provider;
  label: string;
  mechanism: Mechanism;
  description: string;
}> = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", mechanism: "oauth", description: "Email context and follow-ups." },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", label: "Google Calendar", mechanism: "oauth", description: "Meetings, attendees, schedule changes." },
  { slug: "slack", provider: "SLACK", label: "Slack", mechanism: "oauth", description: "Decisions, blockers, customer mentions." },
  { slug: "notion", provider: "NOTION", label: "Notion", mechanism: "oauth", description: "Docs, policies, operating notes." },
  { slug: "calendly", provider: "CALENDLY", label: "Calendly", mechanism: "oauth", description: "Bookings and meeting context." },
  { slug: "linear", provider: "LINEAR", label: "Linear", mechanism: "oauth", description: "Issues, projects, roadmap updates." },
  { slug: "intercom", provider: "INTERCOM", label: "Intercom", mechanism: "oauth", description: "Support conversations and questions." },
  { slug: "jira", provider: "JIRA", label: "Jira", mechanism: "oauth", description: "Tickets, sprints, project status." },
  { slug: "zoom", provider: "ZOOM", label: "Zoom", mechanism: "oauth", description: "Meeting recordings and transcripts." },
  { slug: "stripe", provider: "STRIPE", label: "Stripe", mechanism: "oauth", description: "Payments, subscriptions, revenue." },
  { slug: "attio", provider: "ATTIO", label: "Attio", mechanism: "oauth", description: "CRM records, contacts, deals." },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", mechanism: "oauth", description: "CRM deals, contacts, pipeline." },
  { slug: "quickbooks-online", provider: "QUICKBOOKS_ONLINE", label: "QuickBooks Online", mechanism: "oauth", description: "Invoices, payments, accounting." },
  { slug: "microsoft-365", provider: "MICROSOFT_365", label: "Microsoft 365", mechanism: "oauth", description: "Microsoft mail, calendar, docs, Teams." },
  { slug: "granola", provider: "GRANOLA", label: "Granola", mechanism: "key", description: "Meeting notes, decisions, next steps." },
  { slug: "github", provider: "GITHUB", label: "GitHub", mechanism: "installation", description: "Pull requests, issues, code activity." },
  { slug: "discord", provider: "DISCORD", label: "Discord", mechanism: "token", description: "Server channels and message history." },
];

const RETURN_TO_PATH = "/connections";

/** The exact OAuth callback URL the operator registers with the provider (REQ-E2). */
function callbackUrl(slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/callback`;
}

function authorizeUrl(slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/authorize?returnTo=${encodeURIComponent(RETURN_TO_PATH)}`;
}

// -- OAuth callback outcome (read from ?oauth= on return) ----------------------

type OauthOutcome = "success" | "state_mismatch" | "unsupported" | "missing_config" | "error";
const KNOWN_OUTCOMES: OauthOutcome[] = ["success", "state_mismatch", "unsupported", "missing_config", "error"];

type OauthNotice = { outcome: OauthOutcome; provider?: string; reason?: string };

function sanitizeProvider(raw: string | null): string | undefined {
  if (!raw) return undefined;
  return PROVIDERS.some((p) => p.slug === raw) ? raw : undefined;
}

function sanitizeReason(raw: string | null): string | undefined {
  if (!raw || raw.length > 80) return undefined;
  return /^[A-Za-z0-9_:-]+$/.test(raw) ? raw : undefined;
}

// -- status -> the row's display state (design-brief moment 2 states) ----------

function stateView(status: Status): { label: string; ok: boolean; tone: "ok" | "warn" | "idle" } {
  switch (status) {
    case "READY":
      return { label: "connected", ok: true, tone: "ok" };
    case "PENDING":
      return { label: "verifying", ok: false, tone: "idle" };
    case "ACTION_REQUIRED":
      return { label: "error: needs reconnect", ok: false, tone: "warn" };
    default:
      return { label: "needs-setup", ok: false, tone: "idle" };
  }
}

// -- copy-to-clipboard redirect URL panel (REQ-E2, C-2: copyable truth) --------

function RedirectUrlField({ slug }: { slug: string }) {
  const url = callbackUrl(slug);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Box sx={{ display: "grid", gap: 0.5 }}>
      <Typography sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
        Redirect URL to register with the provider
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center">
        <Box
          data-testid={`redirect-url-${slug}`}
          sx={{
            flex: 1,
            fontFamily: "var(--con-mono)",
            fontSize: 12,
            p: 1,
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 1,
            bgcolor: "action.hover",
            overflowX: "auto",
            whiteSpace: "nowrap",
          }}
        >
          {url}
        </Box>
        <Button size="small" variant="outlined" onClick={() => void copy()} data-testid={`copy-redirect-${slug}`}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </Stack>
    </Box>
  );
}

// -- non-OAuth paste forms (reuse existing generated calls) --------------------

function KeyConnect({
  slug,
  label,
  placeholder,
  onSubmit,
  onConnected,
}: {
  slug: string;
  label: string;
  placeholder: string;
  onSubmit: (value: string) => Promise<unknown>;
  onConnected: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const v = value.trim();
    if (!v) {
      setError(`Enter your ${label} first.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(v);
      setValue("");
      onConnected();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Could not connect ${label}.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <TextField
        size="small"
        type="password"
        placeholder={placeholder}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        disabled={busy}
        error={Boolean(error)}
        helperText={error ?? undefined}
        inputProps={{ "data-testid": `key-input-${slug}`, "aria-label": label }}
        sx={{ flex: 1, "& input": { fontFamily: "var(--con-mono)", fontSize: 12 } }}
      />
      <Button size="small" variant="contained" disabled={busy} onClick={() => void submit()} data-testid={`connect-${slug}`}>
        {busy ? "..." : "Connect"}
      </Button>
    </Stack>
  );
}

// -- the page ------------------------------------------------------------------

export default function ConnectionsPage() {
  const [data, setData] = useState<Connections | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<OauthNotice | null>(null);
  const [search, setSearch] = useState("");
  const [openAdd, setOpenAdd] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<Provider | null>(null);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const result = await listConnections({ signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setData(result);
      setLoadError(null);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setLoadError(err instanceof ApiError ? err.message : "Could not read your connections.");
    } finally {
      if (mountedRef.current && abortRef.current === controller) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Read the F4 OAuth callback outcome from ?oauth= on mount, render it, then clear.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("oauth");
    if (!raw) return;
    const resolved: OauthOutcome = (KNOWN_OUTCOMES as string[]).includes(raw) ? (raw as OauthOutcome) : "error";
    setNotice({
      outcome: resolved,
      provider: sanitizeProvider(params.get("provider")),
      reason: sanitizeReason(params.get("reason")),
    });
    if (resolved === "success") void reload();
    params.delete("oauth");
    params.delete("reason");
    params.delete("provider");
    const next = window.location.pathname + (params.toString() ? `?${params.toString()}` : "");
    window.history.replaceState({}, "", next);
  }, [reload]);

  const rowByProvider = useMemo(() => {
    const map = new Map<Provider, ConnectionRow>();
    for (const c of data?.connections ?? []) map.set(c.provider, c);
    return map;
  }, [data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return PROVIDERS;
    return PROVIDERS.filter((p) => `${p.label} ${p.description} ${p.slug}`.toLowerCase().includes(q));
  }, [search]);

  function syncNow(provider: Provider) {
    setSyncing(provider);
    // Clear the "Syncing..." label when the reload actually RESOLVES (not on a flat
    // cosmetic timer that is decoupled from the fetch). Guarded by mountedRef + a
    // current-provider check so a later sync (or unmount) is not clobbered.
    void reload().finally(() => {
      if (mountedRef.current) setSyncing((cur) => (cur === provider ? null : cur));
    });
  }

  const noticeText = (n: OauthNotice): string => {
    switch (n.outcome) {
      case "success":
        return "Connected. ConnectAI is deriving your brain from this source.";
      case "state_mismatch":
      case "missing_config": {
        const slug = n.provider;
        const expected = slug ? ` Expected redirect URL: ${callbackUrl(slug)}` : "";
        return `Redirect URL mismatch or missing config. Re-check the redirect URL registered with the provider.${expected}`;
      }
      case "unsupported":
        return "That provider is not supported yet.";
      default:
        return "Something went wrong completing the connection. Please try again.";
    }
  };

  return (
    <Box component="section" aria-labelledby="connections-title" sx={{ maxWidth: 880 }}>
      <Typography
        component="span"
        sx={{ fontFamily: "var(--con-mono)", fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", color: "text.secondary" }}
      >
        Operate
      </Typography>
      <Typography id="connections-title" variant="h1" sx={{ mt: 0.5, mb: 1 }}>
        Connections
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 2 }}>
        Connect each tool by registering its redirect URL with the provider, then authorizing. Connect as many as you like.
      </Typography>

      <TextField
        size="small"
        type="search"
        placeholder="Search connectors"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        inputProps={{ "aria-label": "Search connectors", "data-testid": "connections-search" }}
        sx={{ mb: 2, width: 280 }}
      />

      {notice ? (
        // A11Y (design-brief moment 2): the connect outcome must reach a screen
        // reader. role="status" + aria-live="polite" for a benign success, role="alert"
        // (assertive) for a failure, so the operator is notified either way.
        <Alert
          severity={notice.outcome === "success" ? "success" : "error"}
          data-testid="oauth-outcome"
          role={notice.outcome === "success" ? "status" : "alert"}
          aria-live={notice.outcome === "success" ? "polite" : undefined}
          onClose={() => setNotice(null)}
          sx={{ mb: 2 }}
        >
          {noticeText(notice)}
        </Alert>
      ) : null}

      {loadError ? (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => void reload()} data-testid="connections-retry">
              Retry
            </Button>
          }
        >
          {loadError}
        </Alert>
      ) : null}

      {loading && !data ? <LinearProgress aria-label="Loading connections" sx={{ mb: 2 }} /> : null}

      <Stack spacing={1.5} data-testid="connections-list">
        {filtered.map((p) => {
          const row = rowByProvider.get(p.provider);
          const status: Status = row?.status ?? "NOT_CONNECTED";
          const view = stateView(status);
          const isConnected = status === "READY" || status === "ACTION_REQUIRED" || status === "PENDING";
          const uiRow: UiConnectionRow = {
            provider: p.provider,
            status,
            freshness: row?.freshness ?? null,
            lastSyncedAt: row?.lastSyncedAt ?? null,
          };
          const addOpen = openAdd === p.slug;
          return (
            <Box
              key={p.slug}
              data-testid={`connection-${p.slug}`}
              sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1, p: 2 }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Stack direction="row" spacing={1} alignItems="center">
                    <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{p.label}</Typography>
                    <Box
                      component="span"
                      data-testid={`connection-state-${p.slug}`}
                      sx={{
                        fontFamily: "var(--con-mono)",
                        fontSize: 11,
                        color:
                          view.tone === "ok" ? "success.main" : view.tone === "warn" ? "error.main" : "text.disabled",
                      }}
                    >
                      {view.label}
                    </Box>
                  </Stack>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
                    {p.description}
                  </Typography>
                </Box>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  {status === "READY" ? (
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => syncNow(p.provider)}
                      disabled={syncing === p.provider}
                      data-testid={`sync-${p.slug}`}
                    >
                      {syncing === p.provider ? "Syncing..." : "Sync now"}
                    </Button>
                  ) : null}
                  {!isConnected ? (
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={() => setOpenAdd((cur) => (cur === p.slug ? null : p.slug))}
                      data-testid={`add-${p.slug}`}
                    >
                      {addOpen ? "Close" : "Add"}
                    </Button>
                  ) : null}
                </Box>
              </Box>

              {/* The connected/connecting/stale status pill + disconnect/reconnect,
                  reused from @connectai/ui (disconnects via the injected client). */}
              {isConnected ? (
                <Box sx={{ mt: 1.5 }}>
                  <ConnectionHealth
                    row={uiRow}
                    onDisconnected={() => void reload()}
                    suppressReconnect={p.mechanism !== "oauth"}
                  />
                </Box>
              ) : null}

              {/* The add panel: for OAuth, the exact redirect URL + a Connect
                  navigation; for non-OAuth, the paste form. */}
              <Collapse in={addOpen} unmountOnExit>
                <Box sx={{ mt: 1.5, display: "grid", gap: 1.5 }}>
                  {p.mechanism === "oauth" ? (
                    <>
                      <RedirectUrlField slug={p.slug} />
                      <Box>
                        <Button
                          variant="contained"
                          size="small"
                          onClick={() => window.location.assign(authorizeUrl(p.slug))}
                          data-testid={`connect-${p.slug}`}
                        >
                          Connect {p.label}
                        </Button>
                        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.75 }}>
                          Register the redirect URL above, then authorize. You will return here with a green check or a named error.
                        </Typography>
                      </Box>
                    </>
                  ) : p.mechanism === "key" ? (
                    <KeyConnect
                      slug={p.slug}
                      label="Granola API key"
                      placeholder="grn_..."
                      onSubmit={(v) => connectGranola({ apiKey: v })}
                      onConnected={() => {
                        setOpenAdd(null);
                        void reload();
                      }}
                    />
                  ) : p.mechanism === "installation" ? (
                    <KeyConnect
                      slug={p.slug}
                      label="GitHub App installation id"
                      placeholder="installation id"
                      onSubmit={(v) => connectGitHub({ installationId: v })}
                      onConnected={() => {
                        setOpenAdd(null);
                        void reload();
                      }}
                    />
                  ) : (
                    <KeyConnect
                      slug={p.slug}
                      label="Discord bot token"
                      placeholder="bot token"
                      onSubmit={(v) => connectDiscord({ botToken: v })}
                      onConnected={() => {
                        setOpenAdd(null);
                        void reload();
                      }}
                    />
                  )}
                </Box>
              </Collapse>
            </Box>
          );
        })}
        {filtered.length === 0 ? (
          <Box role="status" sx={{ p: 2, color: "text.secondary" }}>
            No connectors match that search.
          </Box>
        ) : null}
      </Stack>
    </Box>
  );
}
