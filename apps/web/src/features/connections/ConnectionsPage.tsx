/**
 * ConnectionsPage: the connect + status surface, rebuilt to the Claude Design
 * handoff (the kit `.conn` rows).
 *
 * Lists the connectable providers each with a Connect button.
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
 * Connect flow unchanged (M5a): OAuth providers redirect to the F4 authorize
 * route via a top-level navigation (carrying the httpOnly __session cookie);
 * Granola takes a pasted grn_ key. On return the F4 callback redirects to
 * /connections?oauth=... which this page reads, renders, then clears.
 *
 * PRIVACY (BINDING): provider + status only, never the mailbox address or a name.
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { Icon, type IconName } from "@/components/icons";
import { useAsync } from "@/hooks/useAsync";
import { apiBaseUrl } from "@/services/api";
import {
  listConnections,
  connectGranola,
  connectGitHub,
  disconnectConnection,
} from "@/services/generated/api-client";
import type { Connections } from "@/services/generated/api-types";

// The provider catalog. The slug is the F4 :provider path segment; provider is
// the ExternalProvider enum GET /connections returns. mechanism distinguishes the
// connect affordance: "oauth" providers redirect to the F4 authorize route;
// "key" providers (Granola) take a pasted API key submitted to a POST route.

type Provider = Connections["connections"][number]["provider"];
type Status = Connections["connections"][number]["status"];
type ConnectionRow = Connections["connections"][number];

// The provider catalog. The slug is the F4 :provider path segment; provider is
// the ExternalProvider enum GET /connections returns. mechanism distinguishes the
// connect affordance: "oauth" providers redirect to the F4 authorize route;
// "key" providers (Granola) take a pasted API key submitted to a POST route;
// "installation" providers (GitHub) take a provider App installation id.
const PROVIDERS: ReadonlyArray<{
  slug: string;
  provider: Provider;
  label: string;
  icon: IconName;
  mechanism: "oauth" | "key" | "installation";
  description: string;
}> = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", icon: "mail", mechanism: "oauth", description: "Finds customer email context and follow-ups." },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", label: "Google Calendar", icon: "calendar", mechanism: "oauth", description: "Adds meetings, attendees, and schedule changes." },
  { slug: "granola", provider: "GRANOLA", label: "Granola", icon: "mic", mechanism: "key", description: "Indexes meeting notes, decisions, and next steps." },
  { slug: "slack", provider: "SLACK", label: "Slack", icon: "slack", mechanism: "oauth", description: "Captures decisions, blockers, and customer mentions." },
  { slug: "notion", provider: "NOTION", label: "Notion", icon: "file", mechanism: "oauth", description: "Reads docs, policies, and operating notes." },
  { slug: "calendly", provider: "CALENDLY", label: "Calendly", icon: "clock", mechanism: "oauth", description: "Adds bookings and customer meeting context." },
  { slug: "linear", provider: "LINEAR", label: "Linear", icon: "file", mechanism: "oauth", description: "Tracks issues, projects, and roadmap updates." },
  { slug: "github", provider: "GITHUB", label: "GitHub", icon: "plug", mechanism: "installation", description: "Surfaces pull requests, issues, and code activity." },
  { slug: "intercom", provider: "INTERCOM", label: "Intercom", icon: "user", mechanism: "oauth", description: "Captures support conversations and customer questions." },
  { slug: "quickbooks-online", provider: "QUICKBOOKS_ONLINE", label: "QuickBooks Online", icon: "file", mechanism: "oauth", description: "Adds invoices, payments, and accounting signals." },
  { slug: "jira", provider: "JIRA", label: "Jira", icon: "plug", mechanism: "oauth", description: "Tracks tickets, sprints, and project status." },
  { slug: "zoom", provider: "ZOOM", label: "Zoom", icon: "video", mechanism: "oauth", description: "Indexes meeting recordings and transcripts." },
  { slug: "stripe", provider: "STRIPE", label: "Stripe", icon: "dollar", mechanism: "oauth", description: "Adds payments, subscriptions, and revenue signals." },
  { slug: "attio", provider: "ATTIO", label: "Attio", icon: "file", mechanism: "oauth", description: "Reads CRM records, contacts, and deal context." },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", icon: "dollar", mechanism: "oauth", description: "Adds CRM deals, contacts, and pipeline context." },
];

const MVP_HIDDEN_PROVIDERS = new Set<Provider>([
  "GRANOLA",
  "HUBSPOT",
  "QUICKBOOKS_ONLINE",
  "STRIPE",
  "ZOOM",
]);
const DISPLAY_PROVIDERS = PROVIDERS.filter((provider) => !MVP_HIDDEN_PROVIDERS.has(provider.provider));

type OauthOutcome = "success" | "state_mismatch" | "unsupported" | "missing_config" | "error";
type OauthProviderSlug = (typeof PROVIDERS)[number]["slug"];
type OauthCallbackNotice = {
  outcome: OauthOutcome;
  provider?: OauthProviderSlug;
  reason?: string;
};

const OUTCOME_COPY: Record<OauthOutcome, { ok: boolean; text: string }> = {
  success: { ok: true, text: "Connected. ConnectAI is now deriving your company brain from this source." },
  state_mismatch: { ok: false, text: "The connection could not be verified. Please try connecting again." },
  unsupported: { ok: false, text: "That provider is not supported yet." },
  missing_config: { ok: false, text: "This connection is not configured on the server yet." },
  error: { ok: false, text: "Something went wrong completing the connection. Please try again." },
};

const PROVIDER_LABEL_BY_SLUG = new Map(PROVIDERS.map((p) => [p.slug, p.label] as const));

const OAUTH_ERROR_REASON_COPY: Record<string, string> = {
  CONFIG_MISSING: "This connection is not configured on the server yet.",
  OAUTH_TOKEN_EXCHANGE_FAILED: "The provider rejected the OAuth token exchange. Check the server logs for the exact provider status.",
  OAUTH_TOKEN_RESPONSE_MALFORMED: "The provider returned an unexpected token response.",
  OAUTH_PROFILE_FAILED: "ConnectAI could not read the Intercom workspace profile.",
  OAUTH_PROFILE_RESPONSE_MALFORMED: "The provider returned an unexpected workspace profile response.",
  credential_upsert_failed: "ConnectAI could not save the connection credential.",
  vault_write_failed: "ConnectAI could not store the provider credential securely.",
};

function sanitizeOauthProvider(raw: string | null): OauthProviderSlug | undefined {
  if (!raw) return undefined;
  return PROVIDERS.some((p) => p.slug === raw) ? (raw as OauthProviderSlug) : undefined;
}

function sanitizeOauthReason(raw: string | null): string | undefined {
  if (!raw || raw.length > 80) return undefined;
  return /^[A-Za-z0-9_:-]+$/.test(raw) ? raw : undefined;
}

function oauthNoticeText(notice: OauthCallbackNotice): string {
  if (notice.outcome !== "error") return OUTCOME_COPY[notice.outcome].text;

  const reasonCopy = notice.reason ? OAUTH_ERROR_REASON_COPY[notice.reason] : undefined;
  if (!reasonCopy) return OUTCOME_COPY.error.text;

  const providerLabel = notice.provider ? PROVIDER_LABEL_BY_SLUG.get(notice.provider) : undefined;
  return providerLabel ? `${providerLabel} authorization succeeded, but ${reasonCopy}` : reasonCopy;
}

const RETURN_TO_PATH = "/connections";
function authorizeUrl(slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/authorize?returnTo=${encodeURIComponent(RETURN_TO_PATH)}`;
}

function timeAgo(iso: string | null): string {
  if (!iso) return "connected";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "connected";
  const mins = Math.max(1, Math.round((Date.now() - then) / 60000));
  if (mins < 60) return `synced ${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `synced ${hrs} hr ago` : `synced ${Math.round(hrs / 24)} d ago`;
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function reconnectCopy(row: ConnectionRow): string {
  const date = formatDate(row?.lastSyncedAt ?? null);
  return date ? `Reconnected ${date}` : "Reconnected";
}

function dataRangeCopy(row: ConnectionRow): string | null {
  const date = formatDate(row?.lastSyncedAt ?? null);
  return date ? `Data through ${date}` : null;
}

function statusView(row: ConnectionRow | undefined): { cls: "ok" | "warn" | "idle"; label: string; sub: string } {
  const status: Status = row?.status ?? "NOT_CONNECTED";
  switch (status) {
    case "READY":
      return { cls: "ok", label: "Connected", sub: timeAgo(row?.lastSyncedAt ?? null) };
    case "ACTION_REQUIRED":
      return { cls: "warn", label: "Action required", sub: "session expired, log in to reconnect" };
    case "PENDING":
      return { cls: "idle", label: "Connecting", sub: "finishing the handshake" };
    default:
      return { cls: "idle", label: "Not connected", sub: "connect to start deriving the brain" };
  }
}

function GranolaConnect({ onConnected }: { onConnected: () => void }) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button className="btn btn-secondary" onClick={() => setOpen(true)} type="button">
        Connect
      </button>
    );
  }

  const submit = async () => {
    const key = apiKey.trim();
    if (!key) {
      setError("Paste your Granola API key first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectGranola({ apiKey: key });
      setApiKey("");
      setOpen(false);
      onConnected();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect Granola.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="conn-key">
      <input
        type="password"
        placeholder="grn_..."
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        disabled={busy}
        data-testid="granola-key-input"
        aria-label="Granola API key"
        aria-invalid={Boolean(error)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
        style={{
          height: 34,
          padding: "0 10px",
          border: "1px solid var(--line-strong)",
          borderRadius: "var(--radius-md)",
          background: "var(--panel)",
          color: "var(--fg)",
          fontFamily: "var(--font-mono)",
          fontSize: 12,
        }}
      />
      <button className="btn btn-primary" disabled={busy} data-testid="connect-granola" onClick={() => void submit()} type="button">
        {busy ? "..." : "Connect"}
      </button>
      {error ? <span style={{ color: "var(--alert)", fontSize: 11 }}>{error}</span> : null}
    </div>
  );
}

function GitHubInstallationConnect({ onConnected }: { onConnected: () => void }) {
  const [open, setOpen] = useState(false);
  const [installationId, setInstallationId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validInstallationId = /^\d+$/.test(installationId.trim());

  const submit = async () => {
    const id = installationId.trim();
    if (!/^\d+$/.test(id)) {
      setError("Paste the numeric GitHub App installation id first.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await connectGitHub({ installationId: id });
      setInstallationId("");
      setOpen(false);
      onConnected();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not connect GitHub. Check the installation and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <button
        className="btn btn-secondary"
        data-testid="connect-github-open"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        type="button"
      >
        Connect
      </button>

      {open ? (
        <div className="conn-modal-backdrop" role="presentation">
          <div className="conn-modal" role="dialog" aria-modal="true" aria-labelledby="github-connect-title">
            <div className="conn-modal-head">
              <div>
                <div className="eyebrow">GitHub App</div>
                <h3 id="github-connect-title">Connect GitHub</h3>
              </div>
              <button
                className="btn btn-ghost"
                disabled={submitting}
                onClick={() => setOpen(false)}
                type="button"
                aria-label="Close GitHub connection dialog"
              >
                Close
              </button>
            </div>

            <div className="conn-modal-body">
              <ol className="conn-steps">
                <li>Open GitHub App installations in another tab.</li>
                <li>Select the ConnectAI app installation you want this workspace to use.</li>
                <li>Copy the numeric installation value from the browser URL and paste it below.</li>
              </ol>
              <a className="conn-external" href="https://github.com/settings/installations" target="_blank" rel="noreferrer">
                Open GitHub App installations
              </a>

              <label className="conn-field">
                <span>Installation value</span>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="12345678"
                  value={installationId}
                  onChange={(e) => {
                    setInstallationId(e.target.value);
                    if (error) setError(null);
                  }}
                  disabled={submitting}
                  data-testid="github-installation-input"
                  aria-label="GitHub installation id"
                  aria-invalid={Boolean(error)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && validInstallationId) void submit();
                  }}
                />
              </label>
              {error ? <span className="conn-installation-error">{error}</span> : null}
            </div>

            <div className="conn-modal-actions">
              <button className="btn btn-ghost" disabled={submitting} onClick={() => setOpen(false)} type="button">
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={submitting || !validInstallationId}
                data-testid="connect-github"
                onClick={() => void submit()}
                type="button"
              >
                {submitting ? "..." : "Connect"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export default function ConnectionsPage() {
  const { data, loading, reload } = useAsync((signal) => listConnections({ signal }), []);
  const [notice, setNotice] = useState<OauthCallbackNotice | null>(null);
  const [busyProvider, setBusyProvider] = useState<Provider | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<Provider | null>(null);
  const [toolSearch, setToolSearch] = useState("");
  // Track the sync-indicator timer so it can be cleared on unmount and replaced
  // on a subsequent sync (avoid a setState after unmount and overlapping timers).
  const syncTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("oauth");
    if (!raw) return;
    const known: OauthOutcome[] = ["success", "state_mismatch", "unsupported", "missing_config", "error"];
    const resolved: OauthOutcome = (known as string[]).includes(raw) ? (raw as OauthOutcome) : "error";
    setNotice({
      outcome: resolved,
      provider: sanitizeOauthProvider(params.get("provider")),
      reason: sanitizeOauthReason(params.get("reason")),
    });
    if (resolved === "success") reload();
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

  const filteredProviders = useMemo(() => {
    const query = toolSearch.trim().toLowerCase();
    if (!query) return DISPLAY_PROVIDERS;
    return DISPLAY_PROVIDERS.filter((p) => {
      return `${p.label} ${p.description} ${p.slug}`.toLowerCase().includes(query);
    });
  }, [toolSearch]);

  async function disconnect(provider: "GMAIL" | "GOOGLE_CALENDAR") {
    setBusyProvider(provider);
    try {
      await disconnectConnection({ provider });
      reload();
    } finally {
      setBusyProvider(null);
    }
  }

  function syncNow(provider: Provider) {
    setSyncingProvider(provider);
    reload();
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      setSyncingProvider((current) => (current === provider ? null : current));
    }, 450);
  }

  return (
    <div className="page connections-page">
      <div style={{ marginBottom: 20 }}>
        <div className="eyebrow">Connection management</div>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 30,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "8px 0 4px",
          }}
        >
          Your connected tools
        </h2>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Connecting is how the brain learns. One action resolves every problem.
        </p>
      </div>

      <label className="conn-search" aria-label="Search tools">
        <Icon name="search" size={16} stroke={1.9} />
        <input
          type="search"
          value={toolSearch}
          onChange={(e) => setToolSearch(e.target.value)}
          placeholder="Search tools"
        />
      </label>

      {notice ? (
        <div
          className="pending"
          data-testid="oauth-outcome"
          style={{ marginBottom: 16, background: OUTCOME_COPY[notice.outcome].ok ? "var(--accent-wash)" : undefined }}
        >
          <span className="txt">{oauthNoticeText(notice)}</span>
          <button className="btn btn-ghost" onClick={() => setNotice(null)} type="button">
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="conn-list">
        {filteredProviders.map((p) => {
          const row = rowByProvider.get(p.provider);
          const view = statusView(row);
          const status = row?.status ?? "NOT_CONNECTED";
          const connected = status === "READY";
          const disconnectable = p.provider === "GMAIL" || p.provider === "GOOGLE_CALENDAR";
          const syncing = syncingProvider === p.provider;
          const range = connected && row ? dataRangeCopy(row) : null;
          return (
            <div className="conn" key={p.slug} data-testid={`connection-${p.slug}`}>
              <div className="ic">
                <Icon name={p.icon} size={18} stroke={1.8} />
              </div>
              <div className="conn-copy">
                <div className="conn-title">
                  <div className="nm">{p.label}</div>
                  <span className={`st ${view.cls}`}>
                    <span className="dot" />
                    {view.label}
                  </span>
                </div>
                <p className="desc">{p.description}</p>
                {connected && row ? (
                  <div className="conn-meta">
                    <span>{loading ? "Checking" : view.sub}</span>
                    <span>{reconnectCopy(row)}</span>
                    {range ? <span>{range}</span> : null}
                  </div>
                ) : null}
              </div>

              <div className="conn-actions">
                {connected ? (
                  <button
                    className={`conn-sync${syncing ? " is-syncing" : ""}`}
                    data-testid={`sync-${p.slug}`}
                    disabled={loading || syncing}
                    onClick={() => syncNow(p.provider)}
                    type="button"
                  >
                    <Icon name="refresh" size={16} stroke={1.9} />
                    Sync now
                  </button>
                ) : null}

                {status === "ACTION_REQUIRED" ? (
                  <button
                    className="btn btn-secondary"
                    data-testid={`connect-${p.slug}`}
                    onClick={() => window.location.assign(authorizeUrl(p.slug))}
                    type="button"
                  >
                    Reconnect
                  </button>
                ) : status === "NOT_CONNECTED" ? (
                  p.mechanism === "key" ? (
                    <GranolaConnect onConnected={reload} />
                  ) : p.mechanism === "installation" ? (
                    <GitHubInstallationConnect onConnected={reload} />
                  ) : (
                    <button
                      className="btn btn-secondary"
                      data-testid={`connect-${p.slug}`}
                      onClick={() => window.location.assign(authorizeUrl(p.slug))}
                      type="button"
                    >
                      Connect
                    </button>
                  )
                ) : status === "READY" && disconnectable ? (
                  <button
                    className="btn btn-ghost"
                    disabled={busyProvider === p.provider}
                    data-testid={`disconnect-${p.slug}`}
                    onClick={() => void disconnect(p.provider as "GMAIL" | "GOOGLE_CALENDAR")}
                    type="button"
                  >
                    Disconnect
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
        {filteredProviders.length === 0 ? (
          <div className="conn-empty" role="status">
            No tools match that search.
          </div>
        ) : null}
      </div>
    </div>
  );
}
