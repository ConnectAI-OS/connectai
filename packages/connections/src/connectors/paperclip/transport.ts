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
import type { ReadWindow } from "@connectai/connectors-core";
import type { PaperclipClient, PaperclipTask } from "../paperclip-connector.js";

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
  actorIds: string[];
}

interface RawComment {
  body: string;
  actorIds: string[];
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

// Collect every actor id present on an issue / comment record (assignee / reporter / author, agent or
// user). These are opaque control-plane ids, hashed-and-discarded downstream; never display names.
function collectActorIds(record: JsonObject, ids: Set<string>): void {
  for (const key of [
    "assigneeAgentId",
    "assigneeUserId",
    "createdByUserId",
    "authorAgentId",
    "authorUserId",
    "reporterId",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) ids.add(value);
  }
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

function parseIssue(value: unknown): RawIssue | null {
  const object = asObject(value);
  const id = getString(object["id"]);
  const identifier = getString(object["identifier"]);
  if (!id || !identifier) return null;
  const actorIds = new Set<string>();
  collectActorIds(object, actorIds);
  return {
    id,
    identifier,
    title: getString(object["title"]),
    status: getString(object["status"]),
    description: typeof object["description"] === "string" ? object["description"] : null,
    occurredAt: parseDate(object["updatedAt"]) ?? parseDate(object["createdAt"]),
    actorIds: Array.from(actorIds),
  };
}

function parseComment(value: unknown): RawComment | null {
  const object = asObject(value);
  const body = getString(object["body"]);
  const actorIds = new Set<string>();
  collectActorIds(object, actorIds);
  if (!body && actorIds.size === 0) return null;
  return { body, actorIds: Array.from(actorIds) };
}

// Fold one issue + its comments into the episode-unit raw text. Title + description first, then each
// comment body delimited so the synthesizer + FTS see coherent boundaries.
function foldRawText(issue: RawIssue, comments: RawComment[]): string {
  const parts: string[] = [`${issue.identifier}: ${issue.title}`.trim(), `Status: ${issue.status}`];
  if (issue.description) parts.push(issue.description);
  for (const comment of comments) {
    if (comment.body) parts.push(`--- comment ---\n${comment.body}`);
  }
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

      // Drain EVERY offset page. The Paperclip list endpoint is a bare array with NO server-side date
      // filter (only limit/offset, CON-77 spike finding), so the window is applied in memory below; we
      // must read all pages to find changed/old items. Comment fetches (the expensive call) are bounded
      // to the windowed subset, not every issue. (Scaling note in SPEC section 8.)
      const rawIssues: RawIssue[] = [];
      let offset = 0;
      for (;;) {
        const params = new URLSearchParams({ limit: String(pageLimit), offset: String(offset) });
        const page = await get(
          `/api/companies/${encodeURIComponent(companyId)}/issues?${params.toString()}`,
        );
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
        const actorIds = new Set<string>(issue.actorIds);
        for (const comment of commentData) {
          for (const id of comment.actorIds) actorIds.add(id);
        }
        items.push({
          externalId: `${companyId}:${issue.id}`,
          occurredAt: issue.occurredAt,
          rawText: foldRawText(issue, commentData),
          participantHandles: Array.from(actorIds),
          permalink: buildPermalink(baseUrl, issue.identifier),
          identifier: issue.identifier,
          status: issue.status,
        });
      }

      const nextCursor = serializeCursor(globalWatermark);
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}
