/**
 * ConnectionsPage: the connect + status surface, rebuilt to the Claude Design
 * handoff (the kit `.conn` rows).
 *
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
  connectGitHub,
  disconnectConnection,
} from "@/services/generated/api-client";
import type { Connections } from "@/services/generated/api-types";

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
}> = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", icon: "mail", mechanism: "oauth" },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", label: "Google Calendar", icon: "calendar", mechanism: "oauth" },
  { slug: "granola", provider: "GRANOLA", label: "Granola", icon: "mic", mechanism: "key" },
  { slug: "slack", provider: "SLACK", label: "Slack", icon: "slack", mechanism: "oauth" },
  { slug: "notion", provider: "NOTION", label: "Notion", icon: "file", mechanism: "oauth" },
  { slug: "calendly", provider: "CALENDLY", label: "Calendly", icon: "clock", mechanism: "oauth" },
  { slug: "linear", provider: "LINEAR", label: "Linear", icon: "file", mechanism: "oauth" },
  { slug: "github", provider: "GITHUB", label: "GitHub", icon: "plug", mechanism: "installation" },
  { slug: "intercom", provider: "INTERCOM", label: "Intercom", icon: "user", mechanism: "oauth" },
  { slug: "quickbooks-online", provider: "QUICKBOOKS_ONLINE", label: "QuickBooks Online", icon: "file", mechanism: "oauth" },
  { slug: "jira", provider: "JIRA", label: "Jira", icon: "plug", mechanism: "oauth" },
  { slug: "zoom", provider: "ZOOM", label: "Zoom", icon: "video", mechanism: "oauth" },
  { slug: "stripe", provider: "STRIPE", label: "Stripe", icon: "dollar", mechanism: "oauth" },
  { slug: "attio", provider: "ATTIO", label: "Attio", icon: "file", mechanism: "oauth" },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", icon: "dollar", mechanism: "oauth" },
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
      <button className="btn btn-secondary" style={{ marginLeft: 12 }} onClick={() => setOpen(true)} type="button">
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
    <div style={{ marginLeft: 12, display: "flex", gap: 8, alignItems: "center" }}>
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
  const [installationId, setInstallationId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    <div style={{ marginLeft: 12, display: "flex", gap: 8, alignItems: "center" }}>
      <input
        type="text"
        inputMode="numeric"
        placeholder="12345678"
        value={installationId}
        onChange={(e) => setInstallationId(e.target.value)}
        disabled={submitting}
        data-testid="github-installation-input"
        aria-label="GitHub installation id"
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
      <button
        className="btn btn-primary"
        disabled={submitting}
        data-testid="connect-github"
        onClick={() => void submit()}
        type="button"
      >
        {submitting ? "..." : "Connect"}
      </button>
      {error ? (
        <span style={{ color: "var(--alert)", fontSize: 11 }}>{error}</span>
      ) : null}
    </div>
  );
}

export default function ConnectionsPage() {
  const { data, loading, reload } = useAsync((signal) => listConnections({ signal }), []);
  const [outcome, setOutcome] = useState<OauthOutcome | null>(null);
  const [busyProvider, setBusyProvider] = useState<Provider | null>(null);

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
          return (
            <div className="conn" key={p.slug} data-testid={`connection-${p.slug}`}>
              <div className="ic">
                <Icon name={p.icon} size={18} stroke={1.8} />
              </div>
              <div>
                <div className="nm">{p.label}</div>
                <div className="sub">{loading ? "checking status" : view.sub}</div>
              </div>
              <span className={`st ${view.cls}`}>
                <span className="dot" />
                {view.label}
              </span>

              {status === "ACTION_REQUIRED" ? (
                <button
                  className="btn btn-secondary"
                  style={{ marginLeft: 12 }}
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
                    style={{ marginLeft: 12 }}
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
                  style={{ marginLeft: 12 }}
                  disabled={busyProvider === p.provider}
                  data-testid={`disconnect-${p.slug}`}
                  onClick={() => void disconnect(p.provider as "GMAIL" | "GOOGLE_CALENDAR")}
                  type="button"
                >
                  Disconnect
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
