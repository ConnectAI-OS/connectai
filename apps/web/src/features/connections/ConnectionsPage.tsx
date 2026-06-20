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
import { ApiError, apiBaseUrl } from "@/services/api";
import {
  listConnections,
  connectGranola,
  connectDiscord,
  connectWithToken,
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

// The lowercase BYO-token discriminator POST /connections/token keys off (CON-31).
// Only Paperclip uses the multi-field token mechanism in the SaaS web UI today
// (the other token-capable providers stay OAuth here); keep this a closed set so
// new token cards must add an explicit field spec below.
type ByoProvider = "paperclip";

type TokenField = { name: string; label: string; placeholder: string; secret: boolean };

// Per-provider BYO-token field specs + guidance (mirrors the self-host console's
// TOKEN_SPECS, CON-79). The guidance spells out the 3-modality base-URL hint.
const TOKEN_SPECS: Record<ByoProvider, { guidance: string; fields: readonly TokenField[] }> = {
  // Paperclip (CON-115 / CON-79 / CON-78): one card serves all three modalities. The
  // operator pastes a long-lived Paperclip API key (minted from an agent page; see
  // CON-125) plus the base URL (host or IP, TLS-aware) and the companyId whose issues
  // to ingest. The base-URL helper spells out the local / team-tailnet / remote forms.
  paperclip: {
    guidance:
      "Paste a long-lived Paperclip API key, your Paperclip base URL, and the companyId whose issues to ingest. Mint the key from a Paperclip agent page (Create API key); use the dedicated read-only ConnectAI-Ingest service agent. Base URL: Local -> localhost:<port>; Team/Tailscale -> your tailnet address; Remote -> your public HTTPS URL.",
    fields: [
      { name: "baseUrl", label: "Paperclip API base URL", placeholder: "http://localhost:3100 or http://100.116.156.44:3100", secret: false },
      { name: "token", label: "Paperclip API key", placeholder: "long-lived API key from an agent page", secret: true },
      { name: "companyId", label: "Company ID", placeholder: "companyId whose issues to ingest", secret: false },
    ],
  },
};

// The provider catalog. The slug is the F4 :provider path segment; provider is
// the ExternalProvider enum GET /connections returns. mechanism distinguishes the
// connect affordance: "oauth" providers redirect to the F4 authorize route;
// "key" providers (Granola) take a pasted API key submitted to a POST route;
// "token" providers (Paperclip) take a multi-field BYO token submitted to
// POST /connections/token; "installation" providers (GitHub) take a provider App
// installation id.
const PROVIDERS: ReadonlyArray<{
  slug: string;
  provider: Provider;
  label: string;
  icon: IconName;
  mechanism: "oauth" | "key" | "discord" | "token";
  byo?: ByoProvider;
  description: string;
}> = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", icon: "mail", mechanism: "oauth", description: "Finds customer email context and follow-ups." },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", label: "Google Calendar", icon: "calendar", mechanism: "oauth", description: "Adds meetings, attendees, and schedule changes." },
  { slug: "granola", provider: "GRANOLA", label: "Granola", icon: "mic", mechanism: "key", description: "Indexes meeting notes, decisions, and next steps." },
  { slug: "slack", provider: "SLACK", label: "Slack", icon: "slack", mechanism: "oauth", description: "Captures decisions, blockers, and customer mentions." },
  { slug: "notion", provider: "NOTION", label: "Notion", icon: "file", mechanism: "oauth", description: "Reads docs, policies, and operating notes." },
  { slug: "calendly", provider: "CALENDLY", label: "Calendly", icon: "clock", mechanism: "oauth", description: "Adds bookings and customer meeting context." },
  { slug: "linear", provider: "LINEAR", label: "Linear", icon: "file", mechanism: "oauth", description: "Tracks issues, projects, and roadmap updates." },
  { slug: "github", provider: "GITHUB", label: "GitHub", icon: "plug", mechanism: "oauth", description: "Surfaces pull requests, issues, and code activity." },
  { slug: "intercom", provider: "INTERCOM", label: "Intercom", icon: "user", mechanism: "oauth", description: "Captures support conversations and customer questions." },
  { slug: "quickbooks-online", provider: "QUICKBOOKS_ONLINE", label: "QuickBooks Online", icon: "file", mechanism: "oauth", description: "Adds invoices, payments, and accounting signals." },
  { slug: "jira", provider: "JIRA", label: "Jira", icon: "plug", mechanism: "oauth", description: "Tracks tickets, sprints, and project status." },
  { slug: "zoom", provider: "ZOOM", label: "Zoom", icon: "video", mechanism: "oauth", description: "Indexes meeting recordings and transcripts." },
  { slug: "stripe", provider: "STRIPE", label: "Stripe", icon: "dollar", mechanism: "oauth", description: "Adds payments, subscriptions, and revenue signals." },
  { slug: "discord", provider: "DISCORD", label: "Discord", icon: "plug", mechanism: "discord", description: "Reads community and support channel context." },
  { slug: "attio", provider: "ATTIO", label: "Attio", icon: "file", mechanism: "oauth", description: "Reads CRM records, contacts, and deal context." },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", icon: "dollar", mechanism: "oauth", description: "Adds CRM deals, contacts, and pipeline context." },
  { slug: "microsoft-365", provider: "MICROSOFT_365", label: "Microsoft 365", icon: "file", mechanism: "oauth", description: "Reads Microsoft mail, calendar, documents, and Teams context." },
  { slug: "paperclip", provider: "PAPERCLIP", label: "Paperclip", icon: "plug", mechanism: "token", byo: "paperclip", description: "Issues, comments, and team identities." },
];

const MVP_HIDDEN_PROVIDERS = new Set<Provider>([
  "DISCORD",
  "HUBSPOT",
  "QUICKBOOKS_ONLINE",
  "STRIPE",
  "ZOOM",
]);

function isVisibleProvider(provider: Provider, row: ConnectionRow | undefined): boolean {
  if (!MVP_HIDDEN_PROVIDERS.has(provider)) return true;
  return Boolean(row);
}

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
      // Fix 2 (honest freshness): the source synced but its data is not searchable yet (every embed
      // failed, e.g. the inference gateway was out of credits). Show the truth instead of a green
      // "Connected ... synced N min ago"; ingest self-heals and this clears once chunks land.
      if (row?.freshness === "degraded") {
        return { cls: "warn", label: "Indexing", sub: "synced, not searchable yet" };
      }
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
  const canSubmit = apiKey.trim().length > 0;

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
    <>
      <button className="btn btn-secondary" onClick={() => setOpen(true)} type="button">
        Connect
      </button>
      {open ? (
        <div className="conn-modal-backdrop" role="presentation">
          <form
            aria-labelledby="granola-connect-title"
            className="conn-modal"
            role="dialog"
            aria-modal="true"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="conn-modal-head">
              <div>
                <div className="eyebrow">API key setup</div>
                <h3 id="granola-connect-title">Connect Granola</h3>
              </div>
              <button
                aria-label="Close Granola dialog"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setOpen(false)}
                type="button"
              >
                Close
              </button>
            </div>

            <ol className="conn-modal-steps">
              <li>Open the Granola desktop app.</li>
              <li>Navigate to Settings -&gt; Connectors -&gt; API keys.</li>
              <li>Click Create new key.</li>
              <li>Choose the note access scopes the key should include.</li>
              <li>Click Generate API Key, then paste the grn_ key here.</li>
            </ol>
            <p className="conn-modal-note">
              On Enterprise plans, an admin may need to enable API access scopes in workspace settings first.
              Granola supports personal note access and public workspace note access.
            </p>

            <label className="conn-modal-field">
              <span>Granola API key</span>
              <input
                type="password"
                placeholder="grn_..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                disabled={busy}
                data-testid="granola-key-input"
                aria-label="Granola API key"
                aria-invalid={Boolean(error)}
              />
            </label>

            {error ? (
              <div className="conn-modal-error" role="alert">
                {error}
              </div>
            ) : null}

            <div className="conn-modal-actions">
              <a href="https://docs.granola.ai/introduction" target="_blank" rel="noreferrer">
                Granola API docs
              </a>
              <button className="btn btn-primary" disabled={busy || !canSubmit} data-testid="connect-granola" type="submit">
                {busy ? "..." : "Connect"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}

function DiscordConnect({ onConnected }: { onConnected: () => void }) {
  const [open, setOpen] = useState(false);
  const [botToken, setBotToken] = useState("");
  const [guildIds, setGuildIds] = useState("");
  const [channelIds, setChannelIds] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSubmit = botToken.trim().length > 0;

  const csv = (value: string): string[] | undefined => {
    const parts = value.split(",").map((part) => part.trim()).filter(Boolean);
    return parts.length > 0 ? parts : undefined;
  };

  const submit = async () => {
    const token = botToken.trim();
    if (!token) {
      setError("Paste your Discord bot token first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectDiscord({
        botToken: token,
        ...(csv(guildIds) ? { guildIds: csv(guildIds) } : {}),
        ...(csv(channelIds) ? { channelIds: csv(channelIds) } : {}),
      });
      setBotToken("");
      setGuildIds("");
      setChannelIds("");
      setOpen(false);
      onConnected();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect Discord.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button className="btn btn-secondary" data-testid="connect-discord" onClick={() => setOpen(true)} type="button">
        Connect
      </button>
      {open ? (
        <div className="conn-modal-backdrop" role="presentation">
          <form
            aria-labelledby="discord-connect-title"
            className="conn-modal"
            role="dialog"
            aria-modal="true"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="conn-modal-head">
              <div>
                <div className="eyebrow">Bot token setup</div>
                <h3 id="discord-connect-title">Connect Discord</h3>
              </div>
              <button
                aria-label="Close Discord dialog"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setOpen(false)}
                type="button"
              >
                Close
              </button>
            </div>

            <p className="conn-modal-note">
              Paste a Discord bot token with Read Message History and Message Content intent enabled.
              Optionally limit ingest to comma-separated guild IDs or channel IDs.
            </p>

            <label className="conn-modal-field">
              <span>Discord bot token</span>
              <input
                type="password"
                placeholder="Bot token"
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                disabled={busy}
                data-testid="discord-bot-token-input"
                aria-label="Discord bot token"
                aria-invalid={Boolean(error)}
              />
            </label>
            <label className="conn-modal-field">
              <span>Guild IDs</span>
              <input
                type="text"
                placeholder="optional, comma-separated"
                value={guildIds}
                onChange={(e) => setGuildIds(e.target.value)}
                disabled={busy}
                data-testid="discord-guild-ids-input"
                aria-label="Discord guild IDs"
              />
            </label>
            <label className="conn-modal-field">
              <span>Channel IDs</span>
              <input
                type="text"
                placeholder="optional, comma-separated"
                value={channelIds}
                onChange={(e) => setChannelIds(e.target.value)}
                disabled={busy}
                data-testid="discord-channel-ids-input"
                aria-label="Discord channel IDs"
              />
            </label>

            {error ? (
              <div className="conn-modal-error" role="alert">
                {error}
              </div>
            ) : null}

            <div className="conn-modal-actions">
              <span className="muted">The token is validated before it is stored.</span>
              <button className="btn btn-primary" disabled={busy || !canSubmit} data-testid="discord-submit" type="submit">
                {busy ? "Validating..." : "Validate & connect"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}

// BYO multi-field token connect (Paperclip, CON-115). Modeled on GranolaConnect's
// modal, but renders the per-field TOKEN_SPEC and submits to POST /connections/token
// as { provider, credentials } (CON-31). The inline error reuses the CON-99
// clamp/classify contract: a bad base URL returns 422 PAPERCLIP_BASE_URL_UNREACHABLE
// and a bad token returns 422 PAPERCLIP_TOKEN_INVALID (both non-401), so the API's
// classified ApiError.message surfaces here verbatim and neither bounces to /login
// nor reads a URL problem as "token invalid".
function TokenConnect({
  slug,
  byo,
  label,
  icon,
  onConnected,
}: {
  slug: string;
  byo: ByoProvider;
  label: string;
  icon: IconName;
  onConnected: () => void;
}) {
  const spec = TOKEN_SPECS[byo];
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = `token-connect-title-${slug}`;

  const close = () => {
    setOpen(false);
    setError(null);
  };

  const submit = async () => {
    const trimmed: Record<string, string> = {};
    for (const f of spec.fields) trimmed[f.name] = (values[f.name] ?? "").trim();
    const missing = spec.fields.find((f) => !trimmed[f.name]);
    if (missing) {
      setError(`Enter ${missing.label} first.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectWithToken({ provider: byo, credentials: trimmed });
      setValues({});
      setOpen(false);
      onConnected();
    } catch (e) {
      // ApiError carries the API's classified message (CON-99); fall back to a
      // generic line for unexpected/network failures.
      setError(
        e instanceof ApiError
          ? e.message
          : `Could not connect ${label}. Check the credentials and try again.`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        className="btn btn-secondary"
        data-testid={`connect-${slug}`}
        onClick={() => setOpen(true)}
        type="button"
      >
        Connect
      </button>
      {open ? (
        <div className="conn-modal-backdrop" role="presentation">
          <form
            aria-labelledby={titleId}
            className="conn-modal"
            role="dialog"
            aria-modal="true"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div className="conn-modal-head">
              <div>
                <div className="eyebrow">Token setup</div>
                <h3 id={titleId}>Connect {label}</h3>
              </div>
              <button
                aria-label={`Close ${label} dialog`}
                className="btn btn-ghost"
                disabled={busy}
                onClick={close}
                type="button"
              >
                Close
              </button>
            </div>

            <p className="conn-modal-note">{spec.guidance}</p>

            {spec.fields.map((f) => (
              <label className="conn-modal-field" key={f.name}>
                <span>{f.label}</span>
                <input
                  type={f.secret ? "password" : "text"}
                  placeholder={f.placeholder}
                  value={values[f.name] ?? ""}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                  disabled={busy}
                  data-testid={`token-field-${slug}-${f.name}`}
                  aria-label={f.label}
                  aria-invalid={Boolean(error)}
                />
              </label>
            ))}

            {error ? (
              <div className="conn-modal-error" role="alert" data-testid={`token-error-${slug}`}>
                {error}
              </div>
            ) : null}

            <div className="conn-modal-actions">
              <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Icon name={icon} size={14} stroke={1.8} />
                Read-only, validated before it is stored.
              </span>
              <button
                className="btn btn-primary"
                disabled={busy}
                data-testid={`token-submit-${slug}`}
                type="submit"
              >
                {busy ? "Validating..." : "Validate & connect"}
              </button>
            </div>
          </form>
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
    const visibleProviders = PROVIDERS.filter((p) => isVisibleProvider(p.provider, rowByProvider.get(p.provider)));
    if (!query) return visibleProviders;
    return visibleProviders.filter((p) => {
      return `${p.label} ${p.description} ${p.slug}`.toLowerCase().includes(query);
    });
  }, [rowByProvider, toolSearch]);

  async function disconnect(provider: Provider) {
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
          const disconnectable = status !== "NOT_CONNECTED";
          const syncing = syncingProvider === p.provider;
          // Fix 2: suppress the "Data through <date>" line when the synced data is not searchable yet
          // (degraded), since that date would misrepresent what is actually answerable.
          const range = connected && row && row.freshness !== "degraded" ? dataRangeCopy(row) : null;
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
                  ) : p.mechanism === "discord" ? (
                    <DiscordConnect onConnected={reload} />
                  ) : p.mechanism === "token" && p.byo ? (
                    <TokenConnect slug={p.slug} byo={p.byo} label={p.label} icon={p.icon} onConnected={reload} />
                  ) : (
                    <a
                      className="btn btn-secondary"
                      data-testid={`connect-${p.slug}`}
                      href={authorizeUrl(p.slug)}
                    >
                      Connect
                    </a>
                  )
                ) : null}

                {disconnectable ? (
                  <button
                    className="btn btn-ghost"
                    disabled={busyProvider === p.provider}
                    data-testid={`disconnect-${p.slug}`}
                    onClick={() => void disconnect(p.provider)}
                    type="button"
                  >
                    {busyProvider === p.provider ? "Disconnecting..." : "Disconnect"}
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
