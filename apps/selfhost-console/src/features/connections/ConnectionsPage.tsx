/**
 * ConnectionsPage (S8, TASK-9; REQ-U3/E2/E3/E4/S3/W2, AC-3; CON-35 sovereign flows):
 * the connect-everything surface (design-brief moment 2). Lists the connector roster
 * with each one's state and hand-holds the per-connector add. Each provider can offer
 * MORE THAN ONE connect method; when it does, a method switcher (ToggleButtonGroup)
 * picks between them and the selected method renders its own form.
 *
 * METHODS:
 *  - oauth (REQ-E2/E3): the exact callback URL the operator registers
 *      ${apiBase}/oauth/${slug}/callback (copyable, monospace) plus a TOP-LEVEL
 *      browser navigation to ${apiBase}/oauth/${slug}/authorize?returnTo=/connections
 *      that carries the httpOnly __session cookie. The F4 authorize + callback own the
 *      exchange. On return the callback redirects to ${WEB_ORIGIN}/connections?oauth=<outcome>
 *      (self-host WEB_ORIGIN = this console), read on mount, rendered, then cleared.
 *  - token (CON-31 / Option D, BYO token): per-provider paste form, masked entry, live
 *      validate via POST /connections/token. Single-token providers send `token`;
 *      multi-field providers (Jira, Zoom) send a `credentials` map. No OAuth app to
 *      register. Validation failure from the live ping is surfaced inline.
 *  - sovereign-google (CON-32 / Option E): service-account JSON key upload + the
 *      domain-wide-delegation setup steps (the SA client_id + exact scopes to authorize
 *      in Google Admin) + the mailbox subjects to impersonate. POST /connections/sovereign/google.
 *      One SA key drives Gmail + Calendar, so connecting from either card connects both.
 *  - sovereign-microsoft (CON-32 / Option E): tenant id / client id / client secret +
 *      the admin-consent link + a live user enumeration (POST .../microsoft/users) the
 *      operator selects from. POST /connections/sovereign/microsoft.
 *  - key / installation / discord-token: the existing single-field paste forms
 *      (Granola grn_ key, GitHub installation id, Discord bot token).
 *
 * RECONNECT / DISCONNECT (REQ-U3, CON-35 AC bullet 4): the connected-row pill + disconnect
 * reuse @connectai/ui ConnectionHealth (DELETE /connections/:provider via the injected
 * UiApiClient). OAuth-only providers keep ConnectionHealth's OAuth Reconnect. Providers
 * with a non-OAuth method re-supply credentials through the Add panel instead (the panel
 * re-opens on ACTION_REQUIRED), so a broken token/sovereign connection is fixable without
 * an OAuth app.
 *
 * RACE DISCIPLINE (S7 review): a mountedRef + AbortController guard the list fetch; the
 * "Syncing..." label is tied to the reload promise resolving, not a cosmetic timer.
 *
 * PRIVACY (BINDING): the roster shows provider + status only (from GET /connections),
 * never a mailbox address or display name. Sovereign credentials (SA key, client secret)
 * are request-only: typed, posted, never echoed back, and held in the vault by the API.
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
import Link from "@mui/material/Link";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Skeleton from "@mui/material/Skeleton";

import { ConnectionHealth, type ConnectionRow as UiConnectionRow } from "@connectai/ui";

import { ApiError, apiBaseUrl } from "@/services/api";
import {
  listConnections,
  connectGranola,
  connectGitHub,
  connectDiscord,
  connectWithToken,
  connectSovereignGoogle,
  connectSovereignMicrosoft,
  listSovereignMicrosoftUsers,
  preflightSovereignGoogle,
  preflightSovereignMicrosoft,
} from "@/services/generated/api-client";
import type { Connections, SovereignPreflight } from "@/services/generated/api-types";

type Provider = Connections["connections"][number]["provider"];
type Status = Connections["connections"][number]["status"];
type ConnectionRow = Connections["connections"][number];

type Method = "oauth" | "token" | "sovereign-google" | "sovereign-microsoft" | "key" | "installation" | "discord-token";

// The lowercase BYO-token discriminator POST /connections/token keys off (CON-31).
type ByoProvider = "slack" | "notion" | "linear" | "stripe" | "intercom" | "calendly" | "hubspot" | "jira" | "zoom" | "paperclip";

type ByoField = { name: string; label: string; placeholder: string; secret: boolean };

// Per-provider Option D field specs + guidance (guidance text mirrors the API descriptors).
const TOKEN_SPECS: Record<ByoProvider, { guidance: string; fields: readonly ByoField[] }> = {
  slack: {
    guidance:
      "Create a Slack app, install it to your workspace, and paste the Bot User OAuth token (xoxb-) or User OAuth token (xoxp-).",
    fields: [{ name: "token", label: "Slack token", placeholder: "xoxb-... or xoxp-...", secret: true }],
  },
  notion: {
    guidance:
      "Create an internal integration at notion.so/my-integrations, share the pages with it, and paste the Internal Integration Token.",
    fields: [{ name: "token", label: "Notion integration token", placeholder: "secret_...", secret: true }],
  },
  linear: {
    guidance: "Create a personal API key in Linear (Settings, Security & access, Personal API keys) and paste it.",
    fields: [{ name: "token", label: "Linear API key", placeholder: "lin_api_...", secret: true }],
  },
  stripe: {
    guidance:
      "Create a restricted API key in Stripe (Developers, API keys) with read access and paste it (rk_live_ or rk_test_).",
    fields: [{ name: "token", label: "Stripe restricted key", placeholder: "rk_live_... or rk_test_...", secret: true }],
  },
  intercom: {
    guidance: "Create an app in the Intercom Developer Hub and paste its Access Token (Configure, Authentication).",
    fields: [{ name: "token", label: "Intercom access token", placeholder: "Access token", secret: true }],
  },
  calendly: {
    guidance: "Create a personal access token in Calendly (Integrations, API & webhooks) and paste it.",
    fields: [{ name: "token", label: "Calendly personal access token", placeholder: "eyJ...", secret: true }],
  },
  hubspot: {
    guidance:
      "Create a private app in HubSpot (Settings, Integrations, Private Apps) with CRM read scopes and paste its access token (pat-).",
    fields: [{ name: "token", label: "HubSpot private app token", placeholder: "pat-...", secret: true }],
  },
  jira: {
    guidance:
      "Create an API token at id.atlassian.com/manage-profile/security/api-tokens, then paste your Atlassian email, the API token, and your site URL.",
    fields: [
      { name: "email", label: "Atlassian email", placeholder: "you@company.com", secret: false },
      { name: "apiToken", label: "API token", placeholder: "API token", secret: true },
      { name: "siteUrl", label: "Site URL", placeholder: "https://your-team.atlassian.net", secret: false },
    ],
  },
  zoom: {
    guidance:
      "Create a Server-to-Server OAuth app in the Zoom Marketplace with cloud_recording read scopes, then paste its Account ID, Client ID, and Client Secret.",
    fields: [
      { name: "accountId", label: "Account ID", placeholder: "Account ID", secret: false },
      { name: "clientId", label: "Client ID", placeholder: "Client ID", secret: false },
      { name: "clientSecret", label: "Client Secret", placeholder: "Client Secret", secret: true },
    ],
  },
  // Paperclip (CON-79 / CON-78): one card serves all three modalities (issues, comments,
  // identities). The operator pastes a board-minted read-only token plus the base URL (host
  // or IP, TLS-aware) and the companyId whose issues to ingest. The base-URL helper spells
  // out the local / team-tailnet / remote forms.
  paperclip: {
    guidance:
      "Paste a board-minted read-only Paperclip API token, your Paperclip base URL, and the companyId whose issues to ingest. Base URL: Local -> localhost:<port>; Team/Tailscale -> your tailnet address; Remote -> your public HTTPS URL.",
    fields: [
      { name: "baseUrl", label: "Paperclip API base URL", placeholder: "http://localhost:3100 or http://100.116.156.44:3100", secret: false },
      { name: "token", label: "Read-only API token", placeholder: "Paperclip read token", secret: true },
      { name: "companyId", label: "Company ID", placeholder: "companyId whose issues to ingest", secret: false },
    ],
  },
};

// The connector roster. slug = the F4 :provider path segment; provider = the
// ExternalProvider enum GET /connections returns. methods (oauth first to preserve the
// default add affordance) selects which forms the Add panel offers. byo = the Option D
// discriminator key when a token method is present.
const PROVIDERS: ReadonlyArray<{
  slug: string;
  provider: Provider;
  label: string;
  methods: readonly Method[];
  byo?: ByoProvider;
  description: string;
}> = [
  { slug: "gmail", provider: "GMAIL", label: "Gmail", methods: ["oauth", "sovereign-google"], description: "Email context and follow-ups." },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", label: "Google Calendar", methods: ["oauth", "sovereign-google"], description: "Meetings, attendees, schedule changes." },
  { slug: "slack", provider: "SLACK", label: "Slack", methods: ["oauth", "token"], byo: "slack", description: "Decisions, blockers, customer mentions." },
  { slug: "notion", provider: "NOTION", label: "Notion", methods: ["oauth", "token"], byo: "notion", description: "Docs, policies, operating notes." },
  { slug: "calendly", provider: "CALENDLY", label: "Calendly", methods: ["oauth", "token"], byo: "calendly", description: "Bookings and meeting context." },
  { slug: "linear", provider: "LINEAR", label: "Linear", methods: ["oauth", "token"], byo: "linear", description: "Issues, projects, roadmap updates." },
  { slug: "intercom", provider: "INTERCOM", label: "Intercom", methods: ["oauth", "token"], byo: "intercom", description: "Support conversations and questions." },
  { slug: "jira", provider: "JIRA", label: "Jira", methods: ["oauth", "token"], byo: "jira", description: "Tickets, sprints, project status." },
  { slug: "zoom", provider: "ZOOM", label: "Zoom", methods: ["oauth", "token"], byo: "zoom", description: "Meeting recordings and transcripts." },
  { slug: "stripe", provider: "STRIPE", label: "Stripe", methods: ["oauth", "token"], byo: "stripe", description: "Payments, subscriptions, revenue." },
  { slug: "attio", provider: "ATTIO", label: "Attio", methods: ["oauth"], description: "CRM records, contacts, deals." },
  { slug: "hubspot", provider: "HUBSPOT", label: "HubSpot", methods: ["oauth", "token"], byo: "hubspot", description: "CRM deals, contacts, pipeline." },
  { slug: "quickbooks-online", provider: "QUICKBOOKS_ONLINE", label: "QuickBooks Online", methods: ["oauth"], description: "Invoices, payments, accounting." },
  { slug: "microsoft-365", provider: "MICROSOFT_365", label: "Microsoft 365", methods: ["oauth", "sovereign-microsoft"], description: "Microsoft mail, calendar, docs, Teams." },
  { slug: "granola", provider: "GRANOLA", label: "Granola", methods: ["key"], description: "Meeting notes, decisions, next steps." },
  { slug: "github", provider: "GITHUB", label: "GitHub", methods: ["installation"], description: "Pull requests, issues, code activity." },
  { slug: "discord", provider: "DISCORD", label: "Discord", methods: ["discord-token"], description: "Server channels and message history." },
  { slug: "paperclip", provider: "PAPERCLIP", label: "Paperclip", methods: ["token"], byo: "paperclip", description: "Issues, comments, and team identities." },
];

const RETURN_TO_PATH = "/connections";

const METHOD_LABEL: Record<Method, string> = {
  oauth: "OAuth",
  token: "Paste a token",
  "sovereign-google": "Service account",
  "sovereign-microsoft": "Tenant app",
  key: "API key",
  installation: "Installation id",
  "discord-token": "Bot token",
};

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

// -- copy-to-clipboard field (the redirect URL + the SA client id reuse this) --

function CopyField({ label, value, testid }: { label: string; value: string; testid: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Box sx={{ display: "grid", gap: 0.5 }}>
      <Typography sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
        {label}
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center">
        <Box
          data-testid={testid}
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
          {value}
        </Box>
        <Button size="small" variant="outlined" onClick={() => void copy()} data-testid={`copy-${testid}`}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </Stack>
    </Box>
  );
}

// -- single-field paste (Granola / GitHub / Discord) ---------------------------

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

// -- Option D: BYO token paste (single or multi field) -------------------------

function TokenConnect({
  slug,
  byo,
  label,
  onConnected,
}: {
  slug: string;
  byo: ByoProvider;
  label: string;
  onConnected: () => void;
}) {
  const spec = TOKEN_SPECS[byo];
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      // Single-token providers send `token`; multi-field providers send a `credentials` map.
      const body =
        spec.fields.length === 1 && spec.fields[0]!.name === "token"
          ? { provider: byo, token: trimmed.token! }
          : { provider: byo, credentials: trimmed };
      await connectWithToken(body);
      setValues({});
      onConnected();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `Could not connect ${label}. Check the credentials and try again.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ display: "grid", gap: 1 }}>
      <Typography variant="caption" color="text.secondary">
        {spec.guidance}
      </Typography>
      {spec.fields.map((f) => (
        <TextField
          key={f.name}
          size="small"
          type={f.secret ? "password" : "text"}
          label={spec.fields.length > 1 ? f.label : undefined}
          placeholder={f.placeholder}
          value={values[f.name] ?? ""}
          onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
          disabled={busy}
          inputProps={{ "data-testid": `token-field-${slug}-${f.name}`, "aria-label": f.label }}
          sx={{ "& input": { fontFamily: "var(--con-mono)", fontSize: 12 } }}
        />
      ))}
      {error ? (
        <Alert severity="error" role="alert" data-testid={`token-error-${slug}`} sx={{ py: 0 }}>
          {error}
        </Alert>
      ) : null}
      <Box>
        <Button size="small" variant="contained" disabled={busy} onClick={() => void submit()} data-testid={`token-submit-${slug}`}>
          {busy ? "Validating..." : "Validate & connect"}
        </Button>
      </Box>
    </Box>
  );
}

// -- Sovereign self-test (CON-74): preflight a sovereign credential against the ---
// real tenant and render the per-check report. A FAILED self-test is a 200 with
// ok:false carrying actionable per-check remediation, NOT an error toast; only a
// malformed request is an error. The report carries pass/fail + status only and
// never echoes the credential (privacy: database.md s5).

type PreflightState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "result"; report: SovereignPreflight }
  | { kind: "error"; message: string };

type PreflightCheck = SovereignPreflight["checks"][number];

/** Run a preflight call with an AbortController, mapping it into PreflightState. */
function usePreflight() {
  const [state, setState] = useState<PreflightState>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const run = useCallback((fn: (signal: AbortSignal) => Promise<SovereignPreflight>) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const report = await fn(controller.signal);
        if (controller.signal.aborted) return;
        setState({ kind: "result", report });
      } catch (e) {
        if (controller.signal.aborted) return;
        // A 400 (malformed request) lands here; ok:false does NOT (it is a 200).
        setState({
          kind: "error",
          message:
            e instanceof ApiError
              ? e.message
              : "Could not run the self-test. Check your connection to the API and try again.",
        });
      }
    })();
  }, []);

  return { state, run };
}

// Status conveyed by text label + glyph + color (never color alone) for a11y.
const CHECK_VIEW: Record<PreflightCheck["status"], { label: string; glyph: string; color: string }> = {
  PASS: { label: "PASS", glyph: "✓", color: "success.main" },
  FAIL: { label: "FAIL", glyph: "✕", color: "error.main" },
  SKIPPED: { label: "SKIPPED", glyph: "–", color: "text.disabled" },
};

function PreflightCheckRow({ check, testid }: { check: PreflightCheck; testid: string }) {
  const view = CHECK_VIEW[check.status] ?? CHECK_VIEW.SKIPPED;
  const isFail = check.status === "FAIL";
  return (
    <Box
      component="li"
      data-testid={testid}
      data-status={check.status}
      sx={{
        display: "grid",
        gap: 0.5,
        p: 1,
        border: "1px solid",
        borderColor: isFail ? "error.main" : "divider",
        borderRadius: 1,
      }}
    >
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Box
          component="span"
          aria-label={view.label}
          sx={{ color: view.color, fontFamily: "var(--con-mono)", fontSize: 11, fontWeight: 700, minWidth: 56 }}
        >
          {view.glyph} {view.label}
        </Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {check.label}
        </Typography>
      </Stack>
      <Typography variant="caption" color="text.secondary">
        {check.message}
      </Typography>
      {/* Load-bearing remediation stays visible (not a tooltip footnote). */}
      {check.remediation ? (
        <Box
          data-testid={`${testid}-remediation`}
          sx={{
            mt: 0.25,
            p: 0.75,
            bgcolor: "action.hover",
            borderRadius: 1,
            borderLeft: "3px solid",
            borderColor: isFail ? "error.main" : "divider",
          }}
        >
          <Typography variant="caption" sx={{ display: "block", color: "text.primary" }}>
            <Box component="span" sx={{ fontWeight: 700 }}>
              Fix:{" "}
            </Box>
            {check.remediation}
          </Typography>
        </Box>
      ) : null}
    </Box>
  );
}

/** The self-test results region: idle (nothing), loading, error (400/network), result (ok or not). */
function PreflightReport({ state, testid }: { state: PreflightState; testid: string }) {
  if (state.kind === "idle") return null;
  return (
    <Box
      data-testid={`${testid}-region`}
      aria-live="polite"
      sx={{ display: "grid", gap: 1, mt: 0.5, minHeight: 96 }}
    >
      {state.kind === "loading" ? (
        <Box data-testid={`${testid}-loading`} sx={{ display: "grid", gap: 0.75 }}>
          <Typography variant="caption" color="text.secondary">
            Running self-test against the tenant...
          </Typography>
          <LinearProgress aria-label="Running self-test" />
          {/* Reserve space so the report does not shift in when checks arrive (no-jank). */}
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} variant="rounded" height={28} />
          ))}
        </Box>
      ) : null}

      {state.kind === "error" ? (
        <Alert severity="error" role="alert" data-testid={`${testid}-error`} sx={{ py: 0 }}>
          {state.message}
        </Alert>
      ) : null}

      {state.kind === "result" ? <PreflightResult report={state.report} testid={testid} /> : null}
    </Box>
  );
}

function PreflightResult({ report, testid }: { report: SovereignPreflight; testid: string }) {
  // Resilient-data-handling: guard a null/missing checks array.
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const subject = report.subject || "the selected mailbox/user";
  return (
    <Box sx={{ display: "grid", gap: 1 }}>
      <Alert
        severity={report.ok ? "success" : "warning"}
        role="status"
        data-testid={`${testid}-summary`}
        sx={{ py: 0 }}
      >
        {report.ok
          ? `Connection verified for ${subject}. All checks passed.`
          : `Self-test found problems for ${subject}. Fix the failing checks below, then re-run.`}
      </Alert>
      {checks.length === 0 ? (
        <Typography variant="caption" color="text.secondary" data-testid={`${testid}-empty`}>
          The self-test returned no checks. Re-run, or contact support if this persists.
        </Typography>
      ) : (
        <Box
          component="ul"
          data-testid={`${testid}-checks`}
          sx={{ listStyle: "none", m: 0, p: 0, display: "grid", gap: 0.75 }}
        >
          {checks.map((c) => (
            <PreflightCheckRow key={c.id} check={c} testid={`${testid}-check-${c.id}`} />
          ))}
        </Box>
      )}
    </Box>
  );
}

// -- Option E (Google): service-account key + DWD setup + mailbox subjects ------

function SovereignGoogleConnect({ slug, onConnected }: { slug: string; onConnected: () => void }) {
  const [key, setKey] = useState<Record<string, unknown> | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [subjectsRaw, setSubjectsRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state: pfState, run: runPreflight } = usePreflight();

  const clientId = typeof key?.client_id === "string" ? (key.client_id as string) : null;
  const SCOPES = "https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/calendar.readonly";

  const parseSubjects = (raw: string) =>
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const subjects = parseSubjects(subjectsRaw);
  const canTest = Boolean(key) && subjects.length > 0;

  // Self-test (CON-74): preflight the SA key + DWD against the first mailbox, before connecting.
  const testConnection = () => {
    if (!key) {
      setError("Upload the service-account JSON key first.");
      return;
    }
    if (subjects.length === 0) {
      setError("Add at least one mailbox to impersonate, then test.");
      return;
    }
    setError(null);
    runPreflight((signal) => preflightSovereignGoogle({ serviceAccountKey: key, subject: subjects[0]! }, { signal }));
  };

  const readText = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error ?? new Error("read failed"));
      reader.readAsText(file);
    });

  const onFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    try {
      const parsed = JSON.parse(await readText(file)) as Record<string, unknown>;
      if (parsed.type !== "service_account" || typeof parsed.client_email !== "string") {
        setError("That file does not look like a Google service-account key (expected a service_account JSON).");
        setKey(null);
        setFileName(null);
        return;
      }
      setKey(parsed);
      setFileName(file.name);
    } catch {
      setError("Could not read that file. Upload the service-account JSON key you downloaded from Google Cloud.");
      setKey(null);
      setFileName(null);
    }
  };

  const submit = async () => {
    if (!key) {
      setError("Upload the service-account JSON key first.");
      return;
    }
    if (subjects.length === 0) {
      setError("Add at least one mailbox to impersonate.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectSovereignGoogle({ serviceAccountKey: key, subjects });
      onConnected();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : "Could not connect. Check the domain-wide-delegation grant and the mailbox addresses, then try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ display: "grid", gap: 1.25 }}>
      <Typography variant="caption" color="text.secondary">
        Connect Gmail and Google Calendar with a Google Workspace service account, no per-user OAuth. One key drives both.
      </Typography>

      <Box>
        <Button size="small" variant="outlined" component="label" data-testid={`sa-upload-btn-${slug}`}>
          {fileName ? `Key: ${fileName}` : "Upload service-account JSON key"}
          <input
            hidden
            type="file"
            accept="application/json,.json"
            data-testid={`sa-upload-${slug}`}
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </Button>
      </Box>

      {clientId ? (
        <Box sx={{ display: "grid", gap: 0.75, p: 1.25, border: "1px solid", borderColor: "divider", borderRadius: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            Authorize domain-wide delegation
          </Typography>
          <Typography variant="caption" color="text.secondary">
            In Google Admin, Security, Access and data control, API controls, Domain-wide delegation, add a new client
            with this client id and these scopes:
          </Typography>
          <CopyField label="Client id (unique ID)" value={clientId} testid={`sa-clientid-${slug}`} />
          <CopyField label="OAuth scopes" value={SCOPES} testid={`sa-scopes-${slug}`} />
        </Box>
      ) : null}

      <TextField
        size="small"
        label="Mailboxes to impersonate"
        placeholder="alice@company.com, bob@company.com"
        value={subjectsRaw}
        onChange={(e) => setSubjectsRaw(e.target.value)}
        disabled={busy}
        multiline
        minRows={2}
        helperText="One per line or comma-separated. Each becomes a connected account."
        inputProps={{ "data-testid": `sa-subjects-${slug}`, "aria-label": "Mailboxes to impersonate" }}
      />

      {error ? (
        <Alert severity="error" role="alert" data-testid={`sovereign-google-error-${slug}`} sx={{ py: 0 }}>
          {error}
        </Alert>
      ) : null}

      <Typography variant="caption" color="text.secondary">
        Test runs a real read against the first mailbox to verify the domain-wide-delegation grant before you connect.
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button
          size="small"
          variant="outlined"
          disabled={busy || !canTest || pfState.kind === "loading"}
          onClick={testConnection}
          data-testid={`preflight-google-${slug}`}
        >
          {pfState.kind === "loading"
            ? "Testing..."
            : pfState.kind === "result" || pfState.kind === "error"
              ? "Re-run self-test"
              : "Test connection"}
        </Button>
        <Button
          size="small"
          variant="contained"
          disabled={busy}
          onClick={() => void submit()}
          data-testid={`sovereign-google-submit-${slug}`}
        >
          {busy ? "Verifying delegation..." : "Verify & connect"}
        </Button>
      </Stack>

      <PreflightReport state={pfState} testid={`preflight-google-${slug}`} />
    </Box>
  );
}

// -- Option E (Microsoft): tenant app + admin consent + user selection ---------

type MsUser = { id: string; email: string; displayName?: string };

function SovereignMicrosoftConnect({ slug, onConnected }: { slug: string; onConnected: () => void }) {
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [users, setUsers] = useState<MsUser[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { state: pfState, run: runPreflight } = usePreflight();

  const appFilled = tenantId.trim() && clientId.trim() && clientSecret.trim();
  const consentUrl = tenantId.trim() && clientId.trim()
    ? `https://login.microsoftonline.com/${encodeURIComponent(tenantId.trim())}/adminconsent?client_id=${encodeURIComponent(clientId.trim())}`
    : null;

  const loadUsers = async () => {
    if (!appFilled) {
      setError("Enter tenant id, client id, and client secret first.");
      return;
    }
    setLoadingUsers(true);
    setError(null);
    try {
      const res = await listSovereignMicrosoftUsers({
        tenantId: tenantId.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
      });
      setUsers(res.users);
      if (res.users.length === 0) {
        setError("No users returned. Confirm admin consent was granted for User.Read.All.");
      }
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : "Could not enumerate users. Confirm the tenant app credentials and that admin consent was granted.",
      );
      setUsers(null);
    } finally {
      setLoadingUsers(false);
    }
  };

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const canTest = Boolean(appFilled) && selected.size > 0;

  // Self-test (CON-74): preflight the tenant app against the first selected user before connecting.
  const testConnection = () => {
    const userId = [...selected][0];
    if (!appFilled) {
      setError("Enter tenant id, client id, and client secret first.");
      return;
    }
    if (!userId) {
      setError("Select a user to test the connection against.");
      return;
    }
    setError(null);
    runPreflight((signal) =>
      preflightSovereignMicrosoft(
        { tenantId: tenantId.trim(), clientId: clientId.trim(), clientSecret: clientSecret.trim(), userId },
        { signal },
      ),
    );
  };

  const submit = async () => {
    const userIds = [...selected];
    if (!appFilled) {
      setError("Enter tenant id, client id, and client secret first.");
      return;
    }
    if (userIds.length === 0) {
      setError("Select at least one user to connect.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectSovereignMicrosoft({
        tenantId: tenantId.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        userIds,
      });
      onConnected();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not connect the tenant app. Check the credentials and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ display: "grid", gap: 1.25 }}>
      <Typography variant="caption" color="text.secondary">
        Connect Microsoft 365 with an Entra app registration (application permissions). Required Graph permissions:
        Mail.Read, Calendars.Read, User.Read.All, granted with admin consent.
      </Typography>

      <TextField
        size="small"
        label="Directory (tenant) id"
        placeholder="00000000-0000-0000-0000-000000000000"
        value={tenantId}
        onChange={(e) => setTenantId(e.target.value)}
        disabled={busy}
        inputProps={{ "data-testid": `ms-tenant-${slug}`, "aria-label": "Tenant id" }}
        sx={{ "& input": { fontFamily: "var(--con-mono)", fontSize: 12 } }}
      />
      <TextField
        size="small"
        label="Application (client) id"
        placeholder="00000000-0000-0000-0000-000000000000"
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
        disabled={busy}
        inputProps={{ "data-testid": `ms-client-${slug}`, "aria-label": "Client id" }}
        sx={{ "& input": { fontFamily: "var(--con-mono)", fontSize: 12 } }}
      />
      <TextField
        size="small"
        type="password"
        label="Client secret"
        placeholder="Client secret value"
        value={clientSecret}
        onChange={(e) => setClientSecret(e.target.value)}
        disabled={busy}
        inputProps={{ "data-testid": `ms-secret-${slug}`, "aria-label": "Client secret" }}
        sx={{ "& input": { fontFamily: "var(--con-mono)", fontSize: 12 } }}
      />

      {consentUrl ? (
        <Typography variant="caption" color="text.secondary">
          Grant admin consent:{" "}
          <Link href={consentUrl} target="_blank" rel="noreferrer" data-testid={`ms-consent-link-${slug}`}>
            open the admin-consent prompt
          </Link>
          .
        </Typography>
      ) : null}

      <Box>
        <Button
          size="small"
          variant="outlined"
          disabled={loadingUsers || !appFilled}
          onClick={() => void loadUsers()}
          data-testid={`ms-load-users-${slug}`}
        >
          {loadingUsers ? "Loading users..." : users ? "Reload users" : "Load users"}
        </Button>
      </Box>

      {users && users.length > 0 ? (
        <Box
          data-testid={`ms-users-${slug}`}
          sx={{ display: "grid", gap: 0.25, maxHeight: 200, overflowY: "auto", border: "1px solid", borderColor: "divider", borderRadius: 1, p: 1 }}
        >
          {users.map((u) => (
            <FormControlLabel
              key={u.id}
              control={
                <Checkbox
                  size="small"
                  checked={selected.has(u.id)}
                  onChange={() => toggle(u.id)}
                  data-testid={`ms-user-${slug}-${u.id}`}
                  inputProps={{ "aria-label": u.email }}
                />
              }
              label={
                <Typography variant="body2">
                  {u.displayName ? `${u.displayName} ` : ""}
                  <Box component="span" sx={{ color: "text.secondary", fontFamily: "var(--con-mono)", fontSize: 12 }}>
                    {u.email}
                  </Box>
                </Typography>
              }
            />
          ))}
        </Box>
      ) : null}

      {error ? (
        <Alert severity="error" role="alert" data-testid={`sovereign-ms-error-${slug}`} sx={{ py: 0 }}>
          {error}
        </Alert>
      ) : null}

      <Typography variant="caption" color="text.secondary">
        Test runs a real Graph read against the first selected user to verify the application permissions and admin
        consent before you connect.
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button
          size="small"
          variant="outlined"
          disabled={busy || !canTest || pfState.kind === "loading"}
          onClick={testConnection}
          data-testid={`preflight-ms-${slug}`}
        >
          {pfState.kind === "loading"
            ? "Testing..."
            : pfState.kind === "result" || pfState.kind === "error"
              ? "Re-run self-test"
              : "Test connection"}
        </Button>
        <Button
          size="small"
          variant="contained"
          disabled={busy}
          onClick={() => void submit()}
          data-testid={`sovereign-ms-submit-${slug}`}
        >
          {busy ? "Connecting..." : "Connect selected users"}
        </Button>
      </Stack>

      <PreflightReport state={pfState} testid={`preflight-ms-${slug}`} />
    </Box>
  );
}

// -- OAuth add panel (redirect URL + authorize navigation) ---------------------

function OauthConnect({ slug, label }: { slug: string; label: string }) {
  return (
    <>
      <CopyField label="Redirect URL to register with the provider" value={callbackUrl(slug)} testid={`redirect-url-${slug}`} />
      <Box>
        <Button
          variant="contained"
          size="small"
          onClick={() => window.location.assign(authorizeUrl(slug))}
          data-testid={`connect-${slug}`}
        >
          Connect {label}
        </Button>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.75 }}>
          Register the redirect URL above, then authorize. You will return here with a green check or a named error.
        </Typography>
      </Box>
    </>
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
  const [method, setMethod] = useState<Record<string, Method>>({});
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
    void reload().finally(() => {
      if (mountedRef.current) setSyncing((cur) => (cur === provider ? null : cur));
    });
  }

  function closeAndReload() {
    setOpenAdd(null);
    void reload();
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
        Connect each tool with OAuth, a pasted token, or a sovereign service account / tenant app. No .env edits. Connect as
        many as you like.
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
          const isReadyOrPending = status === "READY" || status === "PENDING";
          const needsReconnect = status === "ACTION_REQUIRED";
          const uiRow: UiConnectionRow = {
            provider: p.provider,
            status,
            freshness: row?.freshness ?? null,
            lastSyncedAt: row?.lastSyncedAt ?? null,
          };
          // Providers with a non-OAuth method re-supply credentials through the Add panel,
          // so suppress ConnectionHealth's OAuth Reconnect for them (it would need an app).
          const hasNonOauth = p.methods.some((m) => m !== "oauth");
          // Show the Add panel when not connected, or when a non-OAuth connection needs
          // re-supplying (OAuth-only providers reconnect via ConnectionHealth instead).
          const showAdd = !isReadyOrPending && (!needsReconnect || hasNonOauth);
          const active = method[p.slug] ?? p.methods[0]!;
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
                  {showAdd ? (
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={() => setOpenAdd((cur) => (cur === p.slug ? null : p.slug))}
                      data-testid={`add-${p.slug}`}
                    >
                      {addOpen ? "Close" : needsReconnect ? "Fix" : "Add"}
                    </Button>
                  ) : null}
                </Box>
              </Box>

              {/* The connected/connecting/stale status pill + disconnect/reconnect. */}
              {isReadyOrPending || needsReconnect ? (
                <Box sx={{ mt: 1.5 }}>
                  <ConnectionHealth row={uiRow} onDisconnected={() => void reload()} suppressReconnect={hasNonOauth} />
                </Box>
              ) : null}

              {/* The add panel: a method switcher (when >1) then the selected form. */}
              <Collapse in={addOpen} unmountOnExit>
                <Box sx={{ mt: 1.5, display: "grid", gap: 1.5 }}>
                  {p.methods.length > 1 ? (
                    <ToggleButtonGroup
                      size="small"
                      exclusive
                      value={active}
                      onChange={(_e, v: Method | null) => {
                        if (v) setMethod((cur) => ({ ...cur, [p.slug]: v }));
                      }}
                      aria-label={`Connect method for ${p.label}`}
                      data-testid={`method-${p.slug}`}
                    >
                      {p.methods.map((m) => (
                        <ToggleButton key={m} value={m} data-testid={`method-${p.slug}-${m}`} sx={{ textTransform: "none" }}>
                          {METHOD_LABEL[m]}
                        </ToggleButton>
                      ))}
                    </ToggleButtonGroup>
                  ) : null}

                  {active === "oauth" ? (
                    <OauthConnect slug={p.slug} label={p.label} />
                  ) : active === "token" && p.byo ? (
                    <TokenConnect slug={p.slug} byo={p.byo} label={p.label} onConnected={closeAndReload} />
                  ) : active === "sovereign-google" ? (
                    <SovereignGoogleConnect slug={p.slug} onConnected={closeAndReload} />
                  ) : active === "sovereign-microsoft" ? (
                    <SovereignMicrosoftConnect slug={p.slug} onConnected={closeAndReload} />
                  ) : active === "key" ? (
                    <KeyConnect
                      slug={p.slug}
                      label="Granola API key"
                      placeholder="grn_..."
                      onSubmit={(v) => connectGranola({ apiKey: v })}
                      onConnected={closeAndReload}
                    />
                  ) : active === "installation" ? (
                    <KeyConnect
                      slug={p.slug}
                      label="GitHub App installation id"
                      placeholder="installation id"
                      onSubmit={(v) => connectGitHub({ installationId: v })}
                      onConnected={closeAndReload}
                    />
                  ) : (
                    <KeyConnect
                      slug={p.slug}
                      label="Discord bot token"
                      placeholder="bot token"
                      onSubmit={(v) => connectDiscord({ botToken: v })}
                      onConnected={closeAndReload}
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
