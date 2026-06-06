// Map a semantic_search tool-bus result into an MCP CallToolResult.
//
// The MCP `search` tool returns the GOVERNED-RAW substrate to the owner's own
// agent (founder decision: raw chunk text + breadcrumb citations, default raw).
// The mapping is deliberately split across the MCP result fields so any client
// can consume it:
//   - content[] text blocks carry the RAW passage text (what an agent reads), led
//     by a one-line summary;
//   - content[] resource_link blocks carry the breadcrumb permalinks (the
//     spec-blessed citation mechanism), so the agent can cite and the user can
//     click back to the live source;
//   - structuredContent mirrors the passages + freshness as typed JSON for a
//     client that prefers structured output.
// A tool-bus failure maps to an in-band tool error (isError:true) with a generic
// message, NEVER the internal error text (mirrors router.ts's clean-decline
// posture: no raw error detail leaks across the boundary). No em dashes
// (CLAUDE.md).

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppResult } from "../../application/result.js";
import type { Freshness } from "../../application/services/query/freshness.js";

/** The breadcrumb every durable row carries (database.md section 2). */
interface Breadcrumb {
  provider?: string;
  externalId?: string;
  permalink?: string;
}

/** One raw passage as returned by the semantic_search tool body. */
interface SearchPassage {
  chunkId: string;
  text: string;
  score: number;
  sourceType: string;
  occurredAt: Date | string;
  citation: unknown;
}

/** The semantic_search tool-body success payload. */
interface SemanticSearchData {
  passages: SearchPassage[];
  freshness: Freshness;
}

const MAX_DESCRIPTION = 140;

/**
 * The generic in-band tool error: no internal message / code / details cross the
 * boundary (mirrors router.ts's clean-decline posture). Shared by the dispatch-err
 * branch here and the dispatch-throw catch in the search handler, so the
 * "no internal error leaks" guarantee is enforced at one place.
 */
export function searchUnavailableResult(): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: "Search is temporarily unavailable for this workspace. Please try again.",
      },
    ],
    isError: true,
  };
}

function asBreadcrumb(value: unknown): Breadcrumb {
  if (typeof value !== "object" || value === null) return {};
  const b = value as Record<string, unknown>;
  const out: Breadcrumb = {};
  if (typeof b["provider"] === "string") out.provider = b["provider"];
  if (typeof b["externalId"] === "string") out.externalId = b["externalId"];
  if (typeof b["permalink"] === "string") out.permalink = b["permalink"];
  return out;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function linkName(b: Breadcrumb): string {
  const parts = [b.provider, b.externalId].filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
  return parts.length > 0 ? parts.join(" ") : "source";
}

function snippet(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_DESCRIPTION
    ? `${collapsed.slice(0, MAX_DESCRIPTION)}...`
    : collapsed;
}

/**
 * Map a dispatchQueryTool("semantic_search") AppResult to a CallToolResult.
 * `query` is echoed in the summary line only (it is the owner's own text).
 */
export function toSearchToolResult(
  query: string,
  result: AppResult<unknown>,
): CallToolResult {
  if (!result.ok) {
    // In-band tool error: no internal message/details cross the boundary.
    return searchUnavailableResult();
  }

  // Guard the cast: the only caller (semantic_search) always returns a populated
  // object, but defaulting to {} keeps the mapper total over AppResult<unknown>.
  const data = (result.data ?? {}) as Partial<SemanticSearchData>;
  const passages = Array.isArray(data.passages) ? data.passages : [];

  const summary = {
    type: "text" as const,
    text: `Found ${passages.length} passage${passages.length === 1 ? "" : "s"} for: ${JSON.stringify(query)}`,
  };

  const textBlocks = passages.map((p) => ({
    type: "text" as const,
    text: p.text,
  }));

  const links = passages
    .map((p) => ({ p, b: asBreadcrumb(p.citation) }))
    .filter((x) => typeof x.b.permalink === "string" && x.b.permalink.length > 0)
    .map(({ p, b }) => ({
      type: "resource_link" as const,
      uri: b.permalink as string,
      name: linkName(b),
      description: snippet(p.text),
      mimeType: "text/plain",
      annotations: {
        audience: ["user", "assistant"] as ("user" | "assistant")[],
        lastModified: toIso(p.occurredAt),
      },
    }));

  return {
    content: [summary, ...textBlocks, ...links],
    structuredContent: {
      passages: passages.map((p) => ({
        chunkId: p.chunkId,
        text: p.text,
        score: p.score,
        sourceType: p.sourceType,
        occurredAt: toIso(p.occurredAt),
        breadcrumb: asBreadcrumb(p.citation),
      })),
      freshness: data.freshness ?? null,
    },
  };
}
