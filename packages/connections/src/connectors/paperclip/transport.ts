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
type Fetcher = typeof fetch;
type JsonObject = Record<string, unknown>;

export interface PaperclipTransportOptions {
  // Per-request page size for the issue list; defaults to 50. Clamped to a sane ceiling.
  pageLimit?: number;
}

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

  // The single, GET-ONLY network seam. Read-only by construction: no caller can issue a non-GET. A
  // non-2xx is classified and returned as an err (no thrown control flow); the token is never logged.
  async function get(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
    const response = await fetcher(`${baseUrl}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    const data: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }

  async function fetchComments(issueId: string): Promise<AppResult<RawComment[]>> {
    const res = await get(`/api/issues/${encodeURIComponent(issueId)}/comments?order=asc`);
    if (!res.ok) {
      return err({
        code: classify(res.status),
        message: `Paperclip comments failed for issue (${res.status})`,
        statusHint: res.status,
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
          code: classify(res.status),
          message: `Paperclip ping failed (${res.status})`,
          statusHint: res.status,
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
      // The incremental floor: the persisted watermark takes precedence, else the cold-start window.after.
      const skipThrough = cursor.watermark ?? window?.after;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const items: PaperclipTask[] = [];
      let watermark: Date | undefined = cursor.watermark ?? window?.after;
      let offset = 0;

      for (;;) {
        const params = new URLSearchParams({
          limit: String(pageLimit),
          offset: String(offset),
        });
        const page = await get(
          `/api/companies/${encodeURIComponent(companyId)}/issues?${params.toString()}`,
        );
        if (!page.ok) {
          return err({
            code: classify(page.status),
            message: `Paperclip issue list failed (${page.status})`,
            statusHint: page.status,
          });
        }
        const rows = Array.isArray(page.data) ? page.data : [];
        if (rows.length === 0) break;

        for (const row of rows) {
          const issue = parseIssue(row);
          if (!issue) continue;
          // Incremental: skip issues at/below the watermark (already ingested in a prior pass).
          if (
            skipThrough &&
            issue.occurredAt &&
            issue.occurredAt.getTime() <= skipThrough.getTime()
          ) {
            continue;
          }
          const comments = await fetchComments(issue.id);
          if (!comments.ok) return comments;
          const actorIds = new Set<string>(issue.actorIds);
          for (const comment of comments.data) {
            for (const id of comment.actorIds) actorIds.add(id);
          }
          items.push({
            externalId: `${companyId}:${issue.id}`,
            occurredAt: issue.occurredAt,
            rawText: foldRawText(issue, comments.data),
            participantHandles: Array.from(actorIds),
            permalink: buildPermalink(baseUrl, issue.identifier),
            identifier: issue.identifier,
            status: issue.status,
          });
          if (
            issue.occurredAt &&
            (!watermark || issue.occurredAt.getTime() > watermark.getTime())
          ) {
            watermark = issue.occurredAt;
          }
          if (cap && items.length >= cap) break;
        }

        if (cap && items.length >= cap) break;
        if (rows.length < pageLimit) break;
        offset += rows.length;
      }

      const nextCursor = serializeCursor(watermark);
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}
