// The live NotionClient over Notion's REST API (https://api.notion.com). The bot access_token is
// injected by the live factory (read from the vault); this transport never reads the vault and never
// logs the token. It honors the window (window.sinceCursor / window.after -> the last_edited_time
// lower bound, window.limit -> a per-call record cap) and returns the max last_edited_time observed
// serialized as nextCursor.
//
// Enumerate -> fetch blocks -> resolve actors: POST /v1/search (object=page, sorted last_edited_time
// descending, cursor pagination) enumerates the pages the owner shared, then per page GET
// /v1/blocks/{id}/children pulls the block text and the page actor ids (created_by / last_edited_by)
// come from the search result itself. The transport NEVER fetches user emails: the integration runs
// with the WITHOUT-email user capability (NOTION_CONNECTOR.md sections 6.3, 14), so even if /v1/users
// is called the response carries no person.email.
//
// RATE LIMITS (NOTION_CONNECTOR.md section 8): ~3 req/sec average per bot token; a 429 carries a
// Retry-After (seconds). The transport surfaces 429 with the parsed Retry-After so the loop can back
// off (best-effort here; the ingestion cadence owns honoring the per-second ceiling).
//
// PRIVACY: the transport returns NotionPage.rawText (block text + title) for the connector to
// synthesize-and-discard, and participantHandles (cleartext Notion user IDS) for hashing. Nothing here
// writes a durable row; the raw text never leaves the connector's read() iteration.

import { err, ok, type AppResult } from "@connectai/result";
import type { ReadWindow } from "@connectai/connectors-core";
import type { NotionClient, NotionPage } from "../notion-connector.js";

const NOTION_API_BASE = "https://api.notion.com";
// The pinned Notion-Version sent on every request (NOTION_CONNECTOR.md sections 5, 8). Without it
// requests are rejected; pinning keeps the block-tree and object shapes stable across API releases.
// The live factory may override this from Connection.config (notion.notionVersion).
export const DEFAULT_NOTION_VERSION = "2025-09-03";
// Notion page_size ceiling (max 100) on search and block-children.
const PAGE_SIZE = 100;

type Fetcher = typeof fetch;

function authHeaders(token: string, notionVersion: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "notion-version": notionVersion,
    "content-type": "application/json",
    accept: "application/json",
  };
}

export interface NotionTransportOptions {
  // The Notion-Version to pin; defaults to DEFAULT_NOTION_VERSION. Sourced by the live factory from
  // Connection.config (notion.notionVersion) when present.
  notionVersion?: string;
}

export function createNotionTransport(args: {
  token: string;
  fetcher?: Fetcher;
  options?: NotionTransportOptions;
}): NotionClient {
  const apiBase = process.env["NOTION_API_URL"] ?? NOTION_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const notionVersion = args.options?.notionVersion ?? DEFAULT_NOTION_VERSION;

  // A thin Notion REST call wrapper. Notion returns a non-2xx HTTP status with { object: "error",
  // status, code, message } for logical failures. 429 is surfaced with the parsed Retry-After so
  // callers can back off. `data` is the parsed provider JSON (untyped at the boundary).
  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ ok: boolean; status: number; data: any; code?: string; retryAfter?: number }> {
    const response = await fetcher(`${apiBase}${path}`, {
      method,
      headers: authHeaders(args.token, notionVersion),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "1");
      return { ok: false, status: 429, data: null, code: "rate_limited", retryAfter };
    }
    const data: any = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data, code: data?.code };
  }

  // Map a Notion error response to a stable connector error code. 401 (token revoked / integration
  // removed) and a capability 403 (restricted_resource) are the re-auth signals; everything else is a
  // transient provider error (NOTION_CONNECTOR.md sections 9, 11).
  function classify(status: number, code: string | undefined): string {
    if (status === 401 || code === "unauthorized") return "NOTION_UNAUTHORIZED";
    if (status === 403 || code === "restricted_resource") return "NOTION_RESTRICTED_CAPABILITY";
    return "NOTION_PROVIDER_ERROR";
  }

  // Walk a page's block-children tree (paged, recursing into blocks that have children) and join the
  // block text. This is the transient raw the connector synthesizes then drops. Single-page failures
  // are best-effort skipped (a restricted / deleted page is a dead breadcrumb, section 11), not a sweep
  // failure: we return whatever text we gathered.
  async function readBlockText(pageId: string, depth: number): Promise<string> {
    if (depth > 3) return "";
    const texts: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const params = new URLSearchParams({ page_size: String(PAGE_SIZE) });
      if (cursor) params.set("start_cursor", cursor);
      const res = await call("GET", `/v1/blocks/${encodeURIComponent(pageId)}/children?${params.toString()}`);
      if (!res.ok) break;
      const results: any[] = Array.isArray(res.data?.results) ? res.data.results : [];
      for (const block of results) {
        const blockType: string = typeof block?.type === "string" ? block.type : "";
        const payload: any = blockType ? block[blockType] : undefined;
        const richText: any[] = Array.isArray(payload?.rich_text) ? payload.rich_text : [];
        for (const span of richText) {
          const plain = typeof span?.plain_text === "string" ? span.plain_text : "";
          if (plain) texts.push(plain);
        }
        // Recurse into nested children (toggles, list items, nested blocks) within a small depth bound.
        if (block?.has_children === true && typeof block?.id === "string") {
          const nested = await readBlockText(block.id, depth + 1);
          if (nested) texts.push(nested);
        }
      }
      const next: string | undefined =
        typeof res.data?.next_cursor === "string" ? res.data.next_cursor : undefined;
      if (res.data?.has_more !== true || !next) break;
      cursor = next;
    }
    return texts.join("\n");
  }

  // Extract the page title (transient: synthesized then dropped, never durable). Notion exposes the
  // title as a title-typed property whose value is a rich-text array.
  function extractTitle(pageObject: any): string {
    const properties: any = pageObject?.properties;
    if (!properties || typeof properties !== "object") return "";
    for (const key of Object.keys(properties)) {
      const prop: any = properties[key];
      if (prop?.type === "title" && Array.isArray(prop.title)) {
        return prop.title
          .map((span: any) => (typeof span?.plain_text === "string" ? span.plain_text : ""))
          .join("");
      }
    }
    return "";
  }

  // Collect the page actor user IDS for hashing: created_by.id, last_edited_by.id, plus any
  // People-property user ids (database rows). IDS ONLY: never a name, never an email (the no-email
  // capability means person.email is absent anyway).
  function extractActorIds(pageObject: any): string[] {
    const ids = new Set<string>();
    const createdBy = pageObject?.created_by?.id;
    if (typeof createdBy === "string" && createdBy) ids.add(createdBy);
    const lastEditedBy = pageObject?.last_edited_by?.id;
    if (typeof lastEditedBy === "string" && lastEditedBy) ids.add(lastEditedBy);
    const properties: any = pageObject?.properties;
    if (properties && typeof properties === "object") {
      for (const key of Object.keys(properties)) {
        const prop: any = properties[key];
        if (prop?.type === "people" && Array.isArray(prop.people)) {
          for (const person of prop.people) {
            if (typeof person?.id === "string" && person.id) ids.add(person.id);
          }
        }
      }
    }
    return Array.from(ids);
  }

  function buildPermalink(pageObject: any, pageId: string): string {
    if (typeof pageObject?.url === "string" && pageObject.url) return pageObject.url;
    return `https://www.notion.so/${pageId.replace(/-/g, "")}`;
  }

  return {
    async retrieveSelf(): Promise<AppResult<string>> {
      const res = await call("GET", "/v1/users/me");
      if (!res.ok) {
        return err({
          code: classify(res.status, res.code),
          message: `Notion /v1/users/me failed (${res.code ?? `HTTP ${res.status}`})`,
          statusHint: res.status,
        });
      }
      const botId = typeof res.data?.bot?.workspace_name === "string" ? res.data.id : res.data?.id;
      return ok(typeof botId === "string" && botId ? botId : "notion-bot");
    },

    async listPages({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: NotionPage[]; nextCursor?: string }>> {
      // sinceCursor (the persisted last_edited_time watermark) takes precedence over window.after (the
      // cold-start lower bound). before bounds the upper edge of the range.
      const lowerBound = window?.sinceCursor
        ? new Date(window.sinceCursor)
        : window?.after
          ? window.after
          : undefined;
      const upperBound = window?.before;
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;

      const items: NotionPage[] = [];
      let cursor: string | undefined;
      let watermark: Date | undefined = lowerBound;

      // Search is sorted last_edited_time descending. Walk newest-down; stop a page as soon as a result
      // is at/below the lower bound (nothing older can be newer). Search is eventually consistent
      // (section 7.5): overlap is idempotent downstream, absence is not deletion.
      outer: for (;;) {
        const body: Record<string, unknown> = {
          filter: { value: "page", property: "object" },
          sort: { timestamp: "last_edited_time", direction: "descending" },
          page_size: PAGE_SIZE,
        };
        if (cursor) body["start_cursor"] = cursor;
        const res = await call("POST", "/v1/search", body);
        if (!res.ok) {
          return err({
            code: classify(res.status, res.code),
            message: `Notion search failed (${res.code ?? `HTTP ${res.status}`})`,
            statusHint: res.status,
          });
        }

        const results: any[] = Array.isArray(res.data?.results) ? res.data.results : [];
        for (const pageObject of results) {
          if (pageObject?.object !== "page") continue;
          const pageId: string = typeof pageObject?.id === "string" ? pageObject.id : "";
          if (!pageId) continue;
          const lastEditedRaw: string =
            typeof pageObject?.last_edited_time === "string" ? pageObject.last_edited_time : "";
          const lastEdited = lastEditedRaw ? new Date(lastEditedRaw) : null;

          // Lower-bound stop: results are descending, so once we hit at/below the watermark we are done.
          if (lastEdited && lowerBound && lastEdited.getTime() <= lowerBound.getTime()) break outer;
          // Upper bound: skip pages newer than `before` but keep scanning for in-range ones.
          if (lastEdited && upperBound && lastEdited.getTime() > upperBound.getTime()) continue;

          // SYNTHESIZE-AND-DISCARD material: title + block text. Gathered here, returned as rawText for
          // the connector to synthesize then drop; never persisted durably.
          const title = extractTitle(pageObject);
          const blockText = await readBlockText(pageId, 0);
          const rawText = `${title}\n${blockText}`.trim();

          items.push({
            externalId: pageId,
            occurredAt: lastEdited,
            rawText,
            participantHandles: extractActorIds(pageObject),
            permalink: buildPermalink(pageObject, pageId),
          });

          if (lastEdited && (!watermark || lastEdited.getTime() > watermark.getTime())) {
            watermark = lastEdited;
          }
          if (cap && items.length >= cap) break outer;
        }

        const next: string | undefined =
          typeof res.data?.next_cursor === "string" ? res.data.next_cursor : undefined;
        if (res.data?.has_more !== true || !next) break;
        cursor = next;
      }

      const nextCursor = watermark ? watermark.toISOString() : undefined;
      return ok({ items, ...(nextCursor ? { nextCursor } : {}) });
    },
  };
}
