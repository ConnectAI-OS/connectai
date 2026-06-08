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
import { asBreadcrumb, toIso, breadcrumbResourceLink } from "./breadcrumb.js";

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

/**
 * Map a dispatchQueryTool("semantic_search") AppResult to a CallToolResult.
 * `query` is echoed in the summary line only (it is the owner's own text).
 *
 * rawEgress (M4): when true (default), the RAW chunk text crosses the boundary
 * (the governed-raw default). When false, the raw text is WITHELD: the result
 * keeps the chunk ids, scores, source types, and breadcrumb links so the agent
 * can still navigate to the live source, but the raw bodies do not leave
 * ConnectAI. (semantic_search's citation.statement is itself the raw text, so
 * derived-only means withholding the text, not swapping to a derived string.)
 */
export function toSearchToolResult(
  query: string,
  result: AppResult<unknown>,
  rawEgress = true,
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
    text:
      `Found ${passages.length} passage${passages.length === 1 ? "" : "s"} for: ${JSON.stringify(query)}` +
      (rawEgress
        ? ""
        : " (raw text withheld: this workspace has raw egress disabled; follow the source links)"),
  };

  // The raw text crosses the boundary only when rawEgress is on.
  const textBlocks = rawEgress
    ? passages.map((p) => ({ type: "text" as const, text: p.text }))
    : [];

  const links = passages
    .map((p) => breadcrumbResourceLink(p.citation, rawEgress ? p.text : "source", toIso(p.occurredAt)))
    .filter((link): link is NonNullable<typeof link> => link !== null);

  return {
    content: [summary, ...textBlocks, ...links],
    structuredContent: {
      passages: passages.map((p) => ({
        chunkId: p.chunkId,
        ...(rawEgress ? { text: p.text } : {}),
        score: p.score,
        sourceType: p.sourceType,
        occurredAt: toIso(p.occurredAt),
        breadcrumb: asBreadcrumb(p.citation),
      })),
      freshness: data.freshness ?? null,
      rawEgress,
    },
  };
}
