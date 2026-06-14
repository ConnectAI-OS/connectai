// The live PaperclipClient over Paperclip's REST control plane. The durable read token, the base URL
// (host OR IP, TLS-aware), and the companyId are injected by the live factory (read from the vault);
// this transport never reads the vault and never logs the token. It is READ-ONLY BY CONSTRUCTION: the
// single `get()` helper is the only network seam and it physically cannot issue a non-GET.
//
// BASE URL (CON-77 spike finding): the operator supplies a host OR an IP base URL. The Tailscale
// MagicDNS host NXDOMAINs intermittently, so a hardcoded host is forbidden; the base URL is taken
// verbatim (its scheme decides TLS) and only its origin is used to build permalinks.
//
// PAGINATION (CON-77 spike finding): GET /api/companies/{companyId}/issues returns a BARE ARRAY with
// no cursor / Link headers; it honors ?limit and ?offset. The transport drains pages by advancing
// offset until a short page. Comments come from GET /api/issues/{id}/comments?order=asc.
//
// INCREMENTALITY: the M3 window.sinceCursor carries a serialized updatedAt watermark. On an
// incremental pass the transport skips issues whose last-activity time is at/below the watermark and
// returns the new max as nextCursor. A new comment bumps the issue's updatedAt on the control plane,
// so the updatedAt watermark also captures comment activity (the comment-id cursor is subsumed).
//
// PRIVACY: the transport returns PaperclipTask.rawText (issue title + description + joined comment
// bodies) for the connector to synthesize-and-discard, and participantHandles (cleartext actor ids)
// for hashing. Nothing here writes a durable row; the raw text never leaves the connector's read().

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow, ParticipantRole } from "@connectai/connectors-core";
import type {
  PaperclipActor,
  PaperclipClient,
  PaperclipTask,
  PaperclipRun,
  PaperclipDecision,
} from "../paperclip-connector.js";

const PAGE_SIZE = 50;
// Remote-modality hardening defaults (CON-83). Each request is bounded by a per-attempt timeout and a
// small number of retries with exponential backoff + jitter, so a slow / flaky public-HTTPS deployment
// degrades into a clean classified err rather than a hung pass or an uncaught throw.
const DEFAULT_MAX_ATTEMPTS = 3; // total tries (1 initial + 2 retries) on a transient fault
const DEFAULT_BASE_DELAY_MS = 250; // first backoff; doubles each retry
const DEFAULT_MAX_BACKOFF_MS = 5_000; // cap on any single backoff wait (and on a Retry-After hint)
const DEFAULT_TIMEOUT_MS = 15_000; // per-attempt deadline; an over-deadline attempt is a transient fault
type Fetcher = typeof fetch;
type JsonObject = Record<string, unknown>;

export interface PaperclipTransportOptions {
  // Per-request page size for the issue list; defaults to 50. Clamped to a sane ceiling.
  pageLimit?: number;
  // Total attempts per request before a transient fault (network error, timeout, 429, 5xx) surfaces as
  // an err. Defaults to 3. Clamped to >= 1 (1 disables retry).
  maxAttempts?: number;
  // First backoff in ms (doubles each retry, jittered). Defaults to 250.
  baseDelayMs?: number;
  // Cap on any single backoff wait, including a server Retry-After hint. Defaults to 5000.
  maxBackoffMs?: number;
  // Per-attempt deadline in ms. An attempt past it is aborted and treated as a transient fault.
  // Defaults to 15000. <= 0 disables the timeout.
  timeoutMs?: number;
  // Injectable delay (tests pass a no-op so retries do not actually sleep). Defaults to a real timer.
  sleep?: (ms: number) => Promise<void>;
}

// The outcome of a single bounded GET. A success carries the parsed body; a failure carries the
// classified code + message + the originating HTTP status (0 for a network / timeout fault). Callers
// propagate the code verbatim so a remote network/TLS/5xx fault is observable as a real err, never a throw.
type GetOutcome =
  | { ok: true; status: number; data: unknown }
  | { ok: false; status: number; code: string; message: string };

interface PaperclipCursor {
  watermark?: Date;
}

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  status: string;
  description: string | null;
  occurredAt: Date | null;
  // The issue's own structured actors (assignee / creator / reporter) with roles, for the activity
  // graph. Comment + document-revision authors are merged in during listTasks. Phase 2 (CON-82).
  actors: RawActor[];
}

interface RawComment {
  body: string;
  actors: RawActor[];
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" ? (value as JsonObject) : {};
}

function getString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function classify(status: number): string {
  if (status === 401) return "PAPERCLIP_UNAUTHORIZED";
  if (status === 403) return "PAPERCLIP_FORBIDDEN";
  if (status === 429) return "PAPERCLIP_RATE_LIMITED";
  return "PAPERCLIP_PROVIDER_ERROR";
}

// A status worth retrying: 429 (rate limited) and any 5xx (transient upstream fault). 4xx other than
// 429 (a 401/403/404/400) is a permanent condition for this request and is never retried.
function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

// Honor a Retry-After header (delta-seconds; an HTTP-date form is ignored in favor of computed backoff)
// for a 429 / 503, capped at maxBackoffMs. Returns undefined when absent / unparseable so the caller
// falls back to exponential backoff.
function parseRetryAfterMs(headers: Headers, maxBackoffMs: number): number | undefined {
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds * 1000, maxBackoffMs);
}

// Exponential backoff with full jitter, capped. attempt is 0-based (0 = the wait after the first try).
function backoffMs(attempt: number, baseDelayMs: number, maxBackoffMs: number): number {
  const ceiling = Math.min(baseDelayMs * 2 ** attempt, maxBackoffMs);
  return Math.round(ceiling * (0.5 + Math.random() * 0.5));
}

const realSleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

// Validate the operator base URL ONCE at construction. The scheme decides TLS (http stays allowed for a
// local / Tailnet deployment; a public deployment should be https so the bearer token is not sent in
// cleartext, see SELF_HOSTING.md). A non-http(s) or unparseable base URL is a configuration error
// surfaced on every call rather than a malformed request URL that throws at fetch time. NOTE: TLS
// certificate verification is the platform default (undici verifies); this transport installs NO
// insecure dispatcher and offers NO verify-off knob, so a bad/self-signed cert on a public base URL
// fails closed as a transient network fault.
function validateBaseUrl(baseUrl: string): { code: string; message: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return { code: "PAPERCLIP_BASE_URL_INVALID", message: `Paperclip base URL is not a valid URL: ${baseUrl}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      code: "PAPERCLIP_BASE_URL_INVALID",
      message: `Paperclip base URL must be http(s); got ${parsed.protocol}`,
    };
  }
  return null;
}

function parseCursor(value: string | undefined): PaperclipCursor {
  if (!value) return {};
  try {
    const object = asObject(JSON.parse(value));
    if (object["v"] !== 1) return {};
    const watermark = parseDate(object["watermark"]);
    return watermark ? { watermark } : {};
  } catch {
    // Tolerate a bare ISO string from a legacy cursor.
    const watermark = parseDate(value);
    return watermark ? { watermark } : {};
  }
}

function serializeCursor(watermark: Date | undefined): string | undefined {
  if (!watermark) return undefined;
  return JSON.stringify({ v: 1, watermark: watermark.toISOString() });
}

function buildPermalink(baseUrl: string, identifier: string): string {
  const prefix = identifier.split("-")[0];
  if (!prefix || !identifier) return "";
  try {
    return new URL(`/${prefix}/issues/${identifier}`, baseUrl).toString();
  } catch {
    return "";
  }
}

// Build an absolute permalink for an arbitrary company-prefixed path (runs, approvals). `prefix` is the
// company ticket prefix (e.g. CON); an empty prefix or unparseable base yields "" so the breadcrumb
// degrades honestly. Phase 2 (CON-82).
function buildPrefixedPermalink(baseUrl: string, prefix: string, path: string): string {
  if (!prefix) return "";
  try {
    return new URL(`/${prefix}${path}`, baseUrl).toString();
  } catch {
    return "";
  }
}

// Phase 2 (CON-82) actor collection with roles. Each spec entry names a control-plane id field, the
// participation role it implies in this context, and whether the id is an agent (so a display label can
// be attached). The values are cleartext ids consumed transiently; the connector hashes them.
interface RawActor {
  id: string;
  role: ParticipantRole;
  isAgent: boolean;
}
type ActorFieldSpec = ReadonlyArray<readonly [key: string, role: ParticipantRole, isAgent: boolean]>;
function collectActors(record: JsonObject, spec: ActorFieldSpec, out: RawActor[]): void {
  for (const [key, role, isAgent] of spec) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) out.push({ id: value, role, isAgent });
  }
}

// Map raw actors to PaperclipActor edges, attaching the display-label carve-out (a NAME only) for agents
// from the resolved agents map. Users get no label (the read surface exposes only opaque user ids), so
// the edge degrades honestly to an opaque handle. Dedup + role promotion happen in the connector.
function toActors(raw: readonly RawActor[], agentLabels: Map<string, string>): PaperclipActor[] {
  return raw.map((a) => {
    const label = a.isAgent ? agentLabels.get(a.id) : undefined;
    return {
      id: a.id,
      role: a.role,
      ...(label ? { label } : {}),
    };
  });
}

// One activity event over a work item (CON-82). `runId` groups events into a run; `details` carries
// human-readable raw (a comment body snippet, an issue title) -> governed raw, rawChunks ONLY.
interface RawActivityEvent {
  action: string;
  actorType: string;
  actorId: string;
  agentId: string | null;
  runId: string | null;
  detail: string;
  occurredAt: Date | null;
}

// Extract a compact, human-readable detail line from an activity event's `details` object. This is
// GOVERNED RAW (it can contain a comment body snippet / issue title), so it only ever reaches rawText ->
// rawChunks. Pulls the few descriptive fields the control plane sets; falls back to a compact JSON dump.
function extractActivityDetail(details: unknown): string {
  const obj = asObject(details);
  const parts: string[] = [];
  for (const key of ["bodySnippet", "label", "resolutionNote", "handoffReason", "status", "outcome"]) {
    const v = obj[key];
    if (typeof v === "string" && v.length > 0) parts.push(v);
  }
  return parts.join(" | ");
}

function parseActivityEvent(value: unknown): RawActivityEvent | null {
  const object = asObject(value);
  const action = getString(object["action"]);
  const actorId = getString(object["actorId"]);
  if (!action && !actorId) return null;
  return {
    action,
    actorType: getString(object["actorType"]),
    actorId,
    agentId: typeof object["agentId"] === "string" ? object["agentId"] : null,
    runId: typeof object["runId"] === "string" ? object["runId"] : null,
    detail: extractActivityDetail(object["details"]),
    occurredAt: parseDate(object["createdAt"]),
  };
}

// One document revision folded under a work item (CON-82). `title + changeSummary + body` is governed
// raw; the authors become activity-graph edges.
interface RawDocRevision {
  key: string;
  revisionNumber: number;
  title: string;
  changeSummary: string;
  body: string;
  authorIds: RawActor[];
  occurredAt: Date | null;
}

function parseDocRevision(value: unknown): RawDocRevision | null {
  const object = asObject(value);
  const key = getString(object["key"]);
  const body = getString(object["body"]);
  const title = getString(object["title"]);
  if (!body && !title) return null;
  const authorIds: RawActor[] = [];
  collectActors(
    object,
    [
      ["createdByAgentId", "PARTICIPANT", true],
      ["createdByUserId", "PARTICIPANT", false],
    ],
    authorIds,
  );
  return {
    key,
    revisionNumber: typeof object["revisionNumber"] === "number" ? object["revisionNumber"] : 0,
    title,
    changeSummary: getString(object["changeSummary"]),
    body,
    authorIds,
    occurredAt: parseDate(object["createdAt"]),
  };
}

// One approval / governance decision (CON-82).
interface RawApproval {
  id: string;
  type: string;
  status: string;
  title: string;
  summary: string;
  risks: string[];
  decisionNote: string;
  occurredAt: Date | null;
  updatedAt: Date | null;
  actors: RawActor[];
}

function parseApproval(value: unknown): RawApproval | null {
  const object = asObject(value);
  const id = getString(object["id"]);
  if (!id) return null;
  const payload = asObject(object["payload"]);
  const risksRaw = payload["risks"];
  const risks = Array.isArray(risksRaw) ? risksRaw.filter((r): r is string => typeof r === "string") : [];
  const decidedAt = parseDate(object["decidedAt"]);
  const updatedAt = parseDate(object["updatedAt"]);
  const createdAt = parseDate(object["createdAt"]);
  const actors: RawActor[] = [];
  collectActors(
    object,
    [
      ["decidedByUserId", "ORIGINATOR", false],
      ["requestedByAgentId", "PARTICIPANT", true],
      ["requestedByUserId", "PARTICIPANT", false],
    ],
    actors,
  );
  return {
    id,
    type: getString(object["type"]),
    status: getString(object["status"]),
    title: getString(payload["title"]),
    summary: getString(payload["summary"]),
    risks,
    decisionNote: getString(object["decisionNote"]),
    occurredAt: decidedAt ?? updatedAt ?? createdAt,
    updatedAt: updatedAt ?? createdAt,
    actors,
  };
}

function parseIssue(value: unknown): RawIssue | null {
  const object = asObject(value);
  const id = getString(object["id"]);
  const identifier = getString(object["identifier"]);
  if (!id || !identifier) return null;
  // The assignee + creator are the doers (ORIGINATOR); the assignee-user and reporter are PARTICIPANT.
  const actors: RawActor[] = [];
  collectActors(
    object,
    [
      ["assigneeAgentId", "ORIGINATOR", true],
      ["createdByUserId", "ORIGINATOR", false],
      ["assigneeUserId", "PARTICIPANT", false],
      ["reporterId", "PARTICIPANT", false],
    ],
    actors,
  );
  return {
    id,
    identifier,
    title: getString(object["title"]),
    status: getString(object["status"]),
    description: typeof object["description"] === "string" ? object["description"] : null,
    occurredAt: parseDate(object["updatedAt"]) ?? parseDate(object["createdAt"]),
    actors,
  };
}

function parseComment(value: unknown): RawComment | null {
  const object = asObject(value);
  const body = getString(object["body"]);
  // A comment author participates in the issue unit (PARTICIPANT); they may be an agent or a user.
  const actors: RawActor[] = [];
  collectActors(
    object,
    [
      ["authorAgentId", "PARTICIPANT", true],
      ["authorUserId", "PARTICIPANT", false],
    ],
    actors,
  );
  if (!body && actors.length === 0) return null;
  return { body, actors };
}

// Fold one issue + its comments + its document revisions into the episode-unit raw text. Title +
// description first, then each comment body, then each plan/issue-document revision (CON-82: "plan /
// issue-document revisions -> folded chunks under the task"), delimited so the synthesizer + FTS see
// coherent boundaries.
function foldRawText(issue: RawIssue, comments: RawComment[], revisions: RawDocRevision[]): string {
  const parts: string[] = [`${issue.identifier}: ${issue.title}`.trim(), `Status: ${issue.status}`];
  if (issue.description) parts.push(issue.description);
  for (const comment of comments) {
    if (comment.body) parts.push(`--- comment ---\n${comment.body}`);
  }
  for (const rev of revisions) {
    const header = `--- document ${rev.key} (rev ${rev.revisionNumber}) ---`;
    const lines = [header];
    if (rev.title) lines.push(rev.title);
    if (rev.changeSummary) lines.push(`Change: ${rev.changeSummary}`);
    if (rev.body) lines.push(rev.body);
    parts.push(lines.join("\n"));
  }
  return parts.filter((p) => p.length > 0).join("\n\n");
}

// Fold a run's ordered activity events into governed raw text: a header plus one line per event
// (timestamp, action enum, and any human-readable detail). The action enums are non-PII but the detail
// can carry a body snippet, so the whole fold is rawChunks-only. Phase 2 (CON-82).
function foldRunRawText(identifier: string, runId: string, events: RawActivityEvent[]): string {
  const lines = [`Run ${runId} on ${identifier}`];
  for (const e of events) {
    const ts = e.occurredAt ? e.occurredAt.toISOString() : "";
    const detail = e.detail ? `: ${e.detail}` : "";
    lines.push(`${ts} ${e.action}${detail}`.trim());
  }
  return lines.join("\n");
}

// Fold an approval into governed raw text: title + summary + risks + decision note + outcome. Phase 2.
function foldDecisionRawText(approval: RawApproval): string {
  const parts: string[] = [];
  if (approval.title) parts.push(approval.title);
  if (approval.summary) parts.push(approval.summary);
  for (const risk of approval.risks) parts.push(`Risk: ${risk}`);
  if (approval.decisionNote) parts.push(`Decision: ${approval.decisionNote}`);
  parts.push(`Outcome: ${approval.status || "pending"}`);
  return parts.filter((p) => p.length > 0).join("\n\n");
}

export function createPaperclipTransport(args: {
  baseUrl: string;
  token: string;
  companyId: string;
  fetcher?: Fetcher;
  options?: PaperclipTransportOptions;
}): PaperclipClient {
  // Take the operator base URL verbatim (host OR IP; scheme decides TLS). Trim a trailing slash so
  // path concatenation is clean; keep the origin for permalink construction.
  const baseUrl = args.baseUrl.replace(/\/$/, "");
  const { token, companyId } = args;
  const fetcher = args.fetcher ?? fetch;
  const pageLimit =
    args.options?.pageLimit && args.options.pageLimit > 0
      ? Math.min(args.options.pageLimit, PAGE_SIZE)
      : PAGE_SIZE;
  const maxAttempts = Math.max(1, args.options?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs = args.options?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxBackoffMs = args.options?.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const timeoutMs = args.options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = args.options?.sleep ?? realSleep;
  // Validated once: an invalid / non-http(s) base URL short-circuits every request to a clean config err.
  const baseUrlError = validateBaseUrl(baseUrl);

  // The single, GET-ONLY network seam. Read-only by construction: no caller can issue a non-GET. Every
  // outcome is a classified GetOutcome (no thrown control flow escapes), and the token is never logged.
  // Remote hardening (CON-83): each attempt is bounded by a timeout (AbortController); a network/TLS
  // fault, a timeout, a 429, or a 5xx is retried with exponential backoff + jitter (a 429 honors
  // Retry-After) up to maxAttempts; a 401/403/4xx is permanent and returned immediately.
  async function get(path: string): Promise<GetOutcome> {
    if (baseUrlError) return { ok: false, status: 0, ...baseUrlError };

    let last: GetOutcome = { ok: false, status: 0, code: "PAPERCLIP_NETWORK_ERROR", message: "no attempt made" };
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = timeoutMs > 0 ? new AbortController() : undefined;
      const timer =
        controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
      try {
        const response = await fetcher(`${baseUrl}${path}`, {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (response.ok) {
          const data: unknown = await response.json().catch(() => null);
          return { ok: true, status: response.status, data };
        }
        last = {
          ok: false,
          status: response.status,
          code: classify(response.status),
          message: `Paperclip request failed (HTTP ${response.status})`,
        };
        if (!isTransientStatus(response.status) || attempt === maxAttempts - 1) return last;
        const retryAfter = parseRetryAfterMs(response.headers, maxBackoffMs);
        await sleep(retryAfter ?? backoffMs(attempt, baseDelayMs, maxBackoffMs));
      } catch (cause) {
        // A thrown fetch (DNS failure, connection refused, TLS error, or our own abort/timeout) is a
        // transient network fault: classify it, retry with backoff, and surface it as an err if it
        // persists, so a remote outage is observable (lastError) instead of crashing the pass.
        const aborted = cause instanceof Error && cause.name === "AbortError";
        last = {
          ok: false,
          status: 0,
          code: aborted ? "PAPERCLIP_TIMEOUT" : "PAPERCLIP_NETWORK_ERROR",
          message: aborted
            ? `Paperclip request timed out after ${timeoutMs}ms`
            : `Paperclip request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
        if (attempt === maxAttempts - 1) return last;
        await sleep(backoffMs(attempt, baseDelayMs, maxBackoffMs));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return last;
  }

  async function fetchComments(issueId: string): Promise<AppResult<RawComment[]>> {
    const res = await get(`/api/issues/${encodeURIComponent(issueId)}/comments?order=asc`);
    if (!res.ok) {
      return err({
        code: res.code,
        message: `${res.message} (comments for issue)`,
        statusHint: res.status || 502,
      });
    }
    const rows = Array.isArray(res.data) ? res.data : [];
    const comments: RawComment[] = [];
    for (const row of rows) {
      const parsed = parseComment(row);
      if (parsed) comments.push(parsed);
    }
    return ok(comments);
  }

  // Drain EVERY offset page of the company issue list into RawIssue[] (the bare-array list has no
  // server-side date filter, CON-77 spike finding). Shared by listTasks + listRuns (runs gate which
  // issues to fetch activity for by the issue's updatedAt). An auth/permanent failure surfaces as err.
  async function drainIssues(): Promise<AppResult<RawIssue[]>> {
    const rawIssues: RawIssue[] = [];
    let offset = 0;
    for (;;) {
      const params = new URLSearchParams({ limit: String(pageLimit), offset: String(offset) });
      const page = await get(`/api/companies/${encodeURIComponent(companyId)}/issues?${params.toString()}`);
      if (!page.ok) {
        return err({
          code: page.code,
          message: `Paperclip issue list failed: ${page.message}`,
          statusHint: page.status || 502,
        });
      }
      const rows = Array.isArray(page.data) ? page.data : [];
      if (rows.length === 0) break;
      for (const row of rows) {
        const issue = parseIssue(row);
        if (issue) rawIssues.push(issue);
      }
      if (rows.length < pageLimit) break;
      offset += rows.length;
    }
    return ok(rawIssues);
  }

  // Memoized agent-id -> display-name map for the display-label carve-out (database rules section 2).
  // Best-effort: a failure to load the agents list yields an empty map so edges degrade to handle-only
  // rather than failing the pass. Fetched at most once per transport instance.
  let agentLabelsPromise: Promise<Map<string, string>> | undefined;
  function loadAgentLabels(): Promise<Map<string, string>> {
    if (!agentLabelsPromise) {
      agentLabelsPromise = (async () => {
        const labels = new Map<string, string>();
        const res = await get(`/api/companies/${encodeURIComponent(companyId)}/agents`);
        if (res.ok && Array.isArray(res.data)) {
          for (const row of res.data) {
            const obj = asObject(row);
            const id = getString(obj["id"]);
            const name = getString(obj["name"]);
            if (id && name) labels.set(id, name);
          }
        }
        return labels;
      })();
    }
    return agentLabelsPromise;
  }

  // Memoized company ticket prefix (e.g. CON) for run / approval permalinks, derived from the first
  // issue's identifier. Best-effort: "" when no issue is reachable, so the breadcrumb degrades honestly.
  let prefixPromise: Promise<string> | undefined;
  function loadCompanyPrefix(): Promise<string> {
    if (!prefixPromise) {
      prefixPromise = (async () => {
        const res = await get(`/api/companies/${encodeURIComponent(companyId)}/issues?limit=1`);
        if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
          const id = getString(asObject(res.data[0])["identifier"]);
          return id.split("-")[0] ?? "";
        }
        return "";
      })();
    }
    return prefixPromise;
  }

  // Fetch one issue's activity feed (CON-82). The feed is a bare array (no server-side filter); a
  // per-issue failure degrades to no events (the run sync is not wedged by one bad issue), except an
  // auth failure which propagates as the re-auth gate.
  async function fetchActivity(issueId: string): Promise<AppResult<RawActivityEvent[]>> {
    const res = await get(`/api/issues/${encodeURIComponent(issueId)}/activity`);
    if (!res.ok) {
      return err({ code: res.code, message: `${res.message} (activity for issue)`, statusHint: res.status || 502 });
    }
    const rows = Array.isArray(res.data) ? res.data : [];
    const events: RawActivityEvent[] = [];
    for (const row of rows) {
      const parsed = parseActivityEvent(row);
      if (parsed) events.push(parsed);
    }
    return ok(events);
  }

  // Fetch one issue's document revisions across all document keys (CON-82). Lists the documents, then
  // pulls each key's revision history; degrades to none on a per-issue failure (auth propagates).
  async function fetchDocRevisions(issueId: string): Promise<AppResult<RawDocRevision[]>> {
    const list = await get(`/api/issues/${encodeURIComponent(issueId)}/documents`);
    if (!list.ok) {
      return err({ code: list.code, message: `${list.message} (documents for issue)`, statusHint: list.status || 502 });
    }
    const docs = Array.isArray(list.data) ? list.data : [];
    const revisions: RawDocRevision[] = [];
    for (const doc of docs) {
      const key = getString(asObject(doc)["key"]);
      if (!key) continue;
      const res = await get(
        `/api/issues/${encodeURIComponent(issueId)}/documents/${encodeURIComponent(key)}/revisions`,
      );
      if (!res.ok) {
        if (res.code === "PAPERCLIP_UNAUTHORIZED" || res.code === "PAPERCLIP_FORBIDDEN") {
          return err({ code: res.code, message: `${res.message} (document revisions)`, statusHint: res.status || 502 });
        }
        continue;
      }
      const rows = Array.isArray(res.data) ? res.data : [];
      for (const row of rows) {
        const parsed = parseDocRevision(row);
        if (parsed) revisions.push(parsed);
      }
    }
    return ok(revisions);
  }

  // Fetch the company approvals (CON-82). Bare array; an auth/permanent failure surfaces as err.
  async function fetchApprovals(): Promise<AppResult<RawApproval[]>> {
    const res = await get(`/api/companies/${encodeURIComponent(companyId)}/approvals`);
    if (!res.ok) {
      return err({ code: res.code, message: `Paperclip approvals failed: ${res.message}`, statusHint: res.status || 502 });
    }
    const rows = Array.isArray(res.data) ? res.data : [];
    const approvals: RawApproval[] = [];
    for (const row of rows) {
      const parsed = parseApproval(row);
      if (parsed) approvals.push(parsed);
    }
    return ok(approvals);
  }

  return {
    async ping(): Promise<AppResult<string>> {
      const res = await get(`/api/companies/${encodeURIComponent(companyId)}/issues?limit=1`);
      if (!res.ok) {
        return err({
          code: res.code,
          message: `Paperclip ping failed: ${res.message}`,
          statusHint: res.status || 502,
        });
      }
      return ok(companyId);
    },

    async listTasks({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: PaperclipTask[]; nextCursor?: string }>> {
      const cursor = parseCursor(window?.sinceCursor);
      // Bounds. lower (exclusive): the persisted incremental watermark, else the cold-start after-floor.
      // before (exclusive): the BACKFILL upper bound the orchestrator lowers each page to step backward.
      const lower = cursor.watermark ?? window?.after;
      const before = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const drained = await drainIssues();
      if (!drained.ok) return drained;
      const rawIssues = drained.data;

      // The GLOBAL high-water mark (newest issue overall), independent of the window bounds. Returning
      // this as nextCursor means a BACKFILL page (which returns OLDER issues) NEVER moves the
      // incremental cursor backward; an incremental/cold-start pass still advances to the newest seen.
      let globalWatermark: Date | undefined;
      for (const issue of rawIssues) {
        if (issue.occurredAt && (!globalWatermark || issue.occurredAt.getTime() > globalWatermark.getTime())) {
          globalWatermark = issue.occurredAt;
        }
      }

      // Window filter: newer than `lower` (exclusive, so the watermark item is not re-read) AND older
      // than `before` (exclusive, so a backfill page steps strictly backward with no gap or duplicate).
      // An undated issue can only be placed when there is no bound, so it is included only then.
      let windowed = rawIssues.filter((issue) => {
        if (!issue.occurredAt) return !lower && !before;
        if (lower && issue.occurredAt.getTime() <= lower.getTime()) return false;
        if (before && issue.occurredAt.getTime() >= before.getTime()) return false;
        return true;
      });
      // Newest-first so a capped BACKFILL page keeps the NEWEST of the older region: the earliest
      // occurredAt in the returned page becomes the next backfill `before`, stepping backward with no
      // skipped rows (everything not in this page is strictly older than the page and read next time).
      windowed.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
      if (cap) windowed = windowed.slice(0, cap);

      const agentLabels = await loadAgentLabels();
      const items: PaperclipTask[] = [];
      for (const issue of windowed) {
        const comments = await fetchComments(issue.id);
        if (!comments.ok) {
          // An auth failure is the re-auth gate: abort the whole pass. Any other per-issue failure
          // (a 404 / 429 / 5xx on one issue's comments) degrades to no comments so a single bad issue
          // cannot wedge the connection's sync (the issue body still ingests).
          if (comments.error.code === "PAPERCLIP_UNAUTHORIZED" || comments.error.code === "PAPERCLIP_FORBIDDEN") {
            return comments;
          }
        }
        const commentData = comments.ok ? comments.data : [];
        // Document revisions fold under the task (CON-82). Same per-issue resilience: auth aborts, any
        // other failure degrades to no revisions.
        const revs = await fetchDocRevisions(issue.id);
        if (!revs.ok && (revs.error.code === "PAPERCLIP_UNAUTHORIZED" || revs.error.code === "PAPERCLIP_FORBIDDEN")) {
          return revs;
        }
        const revData = revs.ok ? revs.data : [];
        // Activity-graph edges: the issue's own actors + comment authors + document-revision authors.
        const rawActors: RawActor[] = [...issue.actors];
        for (const comment of commentData) rawActors.push(...comment.actors);
        for (const rev of revData) rawActors.push(...rev.authorIds);
        const actors = toActors(rawActors, agentLabels);
        items.push({
          externalId: `${companyId}:${issue.id}`,
          occurredAt: issue.occurredAt,
          rawText: foldRawText(issue, commentData, revData),
          participantHandles: Array.from(new Set(rawActors.map((a) => a.id))),
          permalink: buildPermalink(baseUrl, issue.identifier),
          identifier: issue.identifier,
          status: issue.status,
          actors,
        });
      }

      const nextCursor = serializeCursor(globalWatermark);
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },

    async listRuns({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: PaperclipRun[]; nextCursor?: string }>> {
      const cursor = parseCursor(window?.sinceCursor);
      // The run watermark is over ACTIVITY createdAt (a new run implies new activity); lower/before/cap
      // are applied to the run's occurredAt (its latest event time).
      const lower = cursor.watermark ?? window?.after;
      const before = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const drained = await drainIssues();
      if (!drained.ok) return drained;
      // Gate which issues to fetch activity for: an issue with a run newer than the watermark has its
      // updatedAt >= that run's latest event > lower, so gating by issue.occurredAt > lower never drops a
      // new run while keeping steady-state cheap (only recently-active issues are fetched). With no
      // lower bound (cold start) every issue is a candidate.
      const candidates = drained.data.filter((i) => !lower || !i.occurredAt || i.occurredAt.getTime() > lower.getTime());

      const agentLabels = await loadAgentLabels();
      const runs: PaperclipRun[] = [];
      let maxActivity: Date | undefined;
      let fetchedAny = false;
      for (const issue of candidates) {
        const activity = await fetchActivity(issue.id);
        if (!activity.ok) {
          if (activity.error.code === "PAPERCLIP_UNAUTHORIZED" || activity.error.code === "PAPERCLIP_FORBIDDEN") {
            return activity;
          }
          continue; // a per-issue activity failure degrades to no runs for that issue
        }
        fetchedAny = true;
        // Group this issue's events by run id (oldest-first within a run so the folded log reads in order).
        const byRun = new Map<string, RawActivityEvent[]>();
        for (const e of activity.data) {
          if (e.occurredAt && (!maxActivity || e.occurredAt.getTime() > maxActivity.getTime())) maxActivity = e.occurredAt;
          if (!e.runId) continue;
          const list = byRun.get(e.runId) ?? [];
          list.push(e);
          byRun.set(e.runId, list);
        }
        for (const [runId, events] of byRun) {
          events.sort((a, b) => (a.occurredAt?.getTime() ?? 0) - (b.occurredAt?.getTime() ?? 0));
          const occurredAt = events.reduce<Date | null>(
            (max, e) => (e.occurredAt && (!max || e.occurredAt.getTime() > max.getTime()) ? e.occurredAt : max),
            null,
          );
          // The acting agent (ORIGINATOR) is the run's agentId; other event actors participate.
          const runAgentId = events.find((e) => e.agentId)?.agentId ?? null;
          const rawActors: RawActor[] = [];
          if (runAgentId) rawActors.push({ id: runAgentId, role: "ORIGINATOR", isAgent: true });
          for (const e of events) {
            if (e.actorId && e.actorId !== runAgentId) {
              rawActors.push({ id: e.actorId, role: "PARTICIPANT", isAgent: e.actorType === "agent" });
            }
          }
          const actionLabels = Array.from(new Set(events.map((e) => e.action))).join(", ");
          runs.push({
            externalId: `${companyId}:run:${runId}`,
            occurredAt,
            rawText: foldRunRawText(issue.identifier, runId, events),
            summaryFacts: `Run on ${issue.identifier} (${events.length} actions: ${actionLabels})`,
            permalink: runAgentId
              ? buildPrefixedPermalink(baseUrl, issue.identifier.split("-")[0] ?? "", `/agents/${runAgentId}/runs/${runId}`)
              : "",
            actors: toActors(rawActors, agentLabels),
          });
        }
      }

      // Window the runs by occurredAt (exclusive bounds, newest-first, capped) like the issue path.
      let windowed = runs.filter((run) => {
        if (!run.occurredAt) return !lower && !before;
        if (lower && run.occurredAt.getTime() <= lower.getTime()) return false;
        if (before && run.occurredAt.getTime() >= before.getTime()) return false;
        return true;
      });
      windowed.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
      if (cap) windowed = windowed.slice(0, cap);

      // Advance the watermark to the newest activity SEEN (even if windowed out), so steady state does
      // not reprocess. When nothing was fetched (no candidates), keep the prior watermark (omit cursor).
      const advanced = maxActivity ?? (fetchedAny ? cursor.watermark : undefined);
      const nextCursor = serializeCursor(advanced);
      return ok({ items: windowed, ...(nextCursor ? { nextCursor } : {}) });
    },

    async listDecisions({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: PaperclipDecision[]; nextCursor?: string }>> {
      const cursor = parseCursor(window?.sinceCursor);
      const lower = cursor.watermark ?? window?.after;
      const before = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const approvalsRes = await fetchApprovals();
      if (!approvalsRes.ok) return approvalsRes;
      const approvals = approvalsRes.data;
      const [agentLabels, prefix] = await Promise.all([loadAgentLabels(), loadCompanyPrefix()]);

      // Advance the watermark to the newest approval updatedAt SEEN (independent of the window bounds),
      // mirroring the issue path's global high-water mark.
      let globalWatermark: Date | undefined;
      for (const a of approvals) {
        if (a.updatedAt && (!globalWatermark || a.updatedAt.getTime() > globalWatermark.getTime())) {
          globalWatermark = a.updatedAt;
        }
      }

      const items: PaperclipDecision[] = approvals
        .filter((a) => {
          // Window by the approval's updatedAt (its change time), exclusive bounds.
          if (!a.updatedAt) return !lower && !before;
          if (lower && a.updatedAt.getTime() <= lower.getTime()) return false;
          if (before && a.updatedAt.getTime() >= before.getTime()) return false;
          return true;
        })
        .sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0))
        .map((a) => ({
          externalId: `${companyId}:approval:${a.id}`,
          occurredAt: a.occurredAt,
          rawText: foldDecisionRawText(a),
          summaryFacts: `Approval (${a.type || "decision"}) outcome: ${a.status || "pending"}`,
          permalink: buildPrefixedPermalink(baseUrl, prefix, `/approvals/${a.id}`),
          actors: toActors(a.actors, agentLabels),
        }));
      const capped = cap ? items.slice(0, cap) : items;

      const nextCursor = serializeCursor(globalWatermark);
      return ok({ items: capped, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}
