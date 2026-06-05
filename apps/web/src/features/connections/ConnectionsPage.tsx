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

import { useEffect, useMemo, useState } from "react";

import { Icon, type IconName } from "@/components/icons";
import { useAsync } from "@/hooks/useAsync";
import { apiBaseUrl } from "@/services/api";
import {
  listConnections,
  connectGranola,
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

const PROVIDERS: ReadonlyArray<{
  slug: string;
  provider: Provider;
  label: string;
  icon: IconName;
  mechanism: "oauth" | "key";
  description: string;
  pendingRange: string;
}> = [
  {
    slug: "gmail",
    provider: "GMAIL",
    label: "Gmail",
    icon: "mail",
    mechanism: "oauth",
    description: "Reads customer threads, founder replies, and follow-up context from email.",
    pendingRange: "Data range appears after the first mailbox sync.",
  },
  {
    slug: "google-calendar",
    provider: "GOOGLE_CALENDAR",
    label: "Google Calendar",
    icon: "calendar",
    mechanism: "oauth",
    description: "Adds meeting timing, attendees, and schedule changes to company context.",
    pendingRange: "Data range appears after the first calendar sync.",
  },
  {
    slug: "granola",
    provider: "GRANOLA",
    label: "Granola",
    icon: "mic",
    mechanism: "key",
    description: "Turns meeting notes into searchable decisions, objections, and next steps.",
    pendingRange: "Data range appears after the first notes sync.",
  },
  {
    slug: "slack",
    provider: "SLACK",
    label: "Slack",
    icon: "slack",
    mechanism: "oauth",
    description: "Pulls channel decisions, blockers, and customer mentions into the brain.",
    pendingRange: "Data range appears after the first workspace sync.",
  },
  {
    slug: "notion",
    provider: "NOTION",
    label: "Notion",
    icon: "file",
    mechanism: "oauth",
    description: "Brings docs, policies, and operating notes into durable company memory.",
    pendingRange: "Data range appears after the first docs sync.",
  },
  {
    slug: "calendly",
    provider: "CALENDLY",
    label: "Calendly",
    icon: "calendar",
    mechanism: "oauth",
    description: "Tracks booking activity, scheduling changes, and customer meeting context.",
    pendingRange: "Data range appears after the first booking sync.",
  },
];

type OauthOutcome = "success" | "state_mismatch" | "unsupported" | "missing_config" | "error";

const OUTCOME_COPY: Record<OauthOutcome, { ok: boolean; text: string }> = {
  success: { ok: true, text: "Connected. ConnectAI is now deriving your company brain from this source." },
  state_mismatch: { ok: false, text: "The connection could not be verified. Please try connecting again." },
  unsupported: { ok: false, text: "That provider is not supported yet." },
  missing_config: { ok: false, text: "This connection is not configured on the server yet." },
  error: { ok: false, text: "Something went wrong completing the connection. Please try again." },
};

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

function reconnectCopy(row: ConnectionRow | undefined): string {
  const date = formatDate(row?.lastSyncedAt ?? null);
  if (row?.status === "READY" && date) return `Reconnected ${date}`;
  if (row?.status === "ACTION_REQUIRED" && date) return `Reconnect needed since ${date}`;
  if (row?.status === "PENDING") return "Reconnection in progress";
  return "Reconnect after authorization";
}

function dataRangeCopy(row: ConnectionRow | undefined, pendingRange: string): string {
  const date = formatDate(row?.lastSyncedAt ?? null);
  if (row?.status === "READY" && date) return `Data range: earliest record pending to ${date}`;
  if (row?.status === "ACTION_REQUIRED" && date) return `Data range: earliest record pending to ${date}`;
  return pendingRange;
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

export default function ConnectionsPage() {
  const { data, loading, reload } = useAsync((signal) => listConnections({ signal }), []);
  const [outcome, setOutcome] = useState<OauthOutcome | null>(null);
  const [busyProvider, setBusyProvider] = useState<Provider | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<Provider | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("oauth");
    if (!raw) return;
    const known: OauthOutcome[] = ["success", "state_mismatch", "unsupported", "missing_config", "error"];
    const resolved: OauthOutcome = (known as string[]).includes(raw) ? (raw as OauthOutcome) : "error";
    setOutcome(resolved);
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
    window.setTimeout(() => {
      setSyncingProvider((current) => (current === provider ? null : current));
    }, 450);
  }

  return (
    <div className="page">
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

      {outcome ? (
        <div
          className="pending"
          data-testid="oauth-outcome"
          style={{ marginBottom: 16, background: OUTCOME_COPY[outcome].ok ? "var(--accent-wash)" : undefined }}
        >
          <span className="txt">{OUTCOME_COPY[outcome].text}</span>
          <button className="btn btn-ghost" onClick={() => setOutcome(null)} type="button">
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="conn-list">
        {PROVIDERS.map((p) => {
          const row = rowByProvider.get(p.provider);
          const view = statusView(row);
          const status = row?.status ?? "NOT_CONNECTED";
          const disconnectable = p.provider === "GMAIL" || p.provider === "GOOGLE_CALENDAR";
          const syncing = syncingProvider === p.provider;
          return (
            <div className="conn" key={p.slug} data-testid={`connection-${p.slug}`}>
              <div className="ic">
                <Icon name={p.icon} size={18} stroke={1.8} />
              </div>
              <div className="conn-copy">
                <div className="nm">{p.label}</div>
                <p className="desc">{p.description}</p>
                <div className="conn-meta">
                  <span>{loading ? "Checking status" : view.sub}</span>
                  <span>{reconnectCopy(row)}</span>
                  <span>{dataRangeCopy(row, p.pendingRange)}</span>
                </div>
              </div>
              <span className={`st ${view.cls}`}>
                <span className="dot" />
                {view.label}
              </span>

              <div className="conn-actions">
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
      </div>
    </div>
  );
}
