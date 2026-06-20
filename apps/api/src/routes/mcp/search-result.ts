// Map a semantic_search tool-bus result into an MCP CallToolResult.
//
// The MCP `search` tool returns the GOVERNED-RAW substrate to the owner's own
// agent. MCP egress is UNGATED (posture change 2026-06-19, .claude/rules/database.md
// section 8): the raw chunk text + breadcrumb citations always cross to the
// authenticated, workspace-scoped owner agent (the owner reading their own data).
// Storage stays governed (encrypted, RLS-isolated, retention-controlled, purgeable);
// this is an egress change only. The mapping is split across the MCP result fields
// so any client can consume it:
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
import { asBreadcrumb, toIso } from "./breadcrumb.js";
import { toMcpCitation, citationResourceLink } from "./citation.js";
import { localizeIso, type TimeContext } from "./time-context.js";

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
 * Egress is ungated (2026-06-19): the RAW chunk text always crosses the boundary
 * to the owner's own workspace-scoped agent (semantic_search's citation.statement
 * IS the raw text). Storage stays governed per .claude/rules/database.md sections
 * 1-7; only the prior egress-withholding toggle is gone (section 8).
 */
export function toSearchToolResult(
  query: string,
  result: AppResult<unknown>,
  timeContext?: TimeContext,
): CallToolResult {
  if (!result.ok) {
    // In-band tool error: no internal message/details cross the boundary.
    return searchUnavailableResult();
  }

  // Guard the cast: the only caller (semantic_search) always returns a populated
  // object, but defaulting to {} keeps the mapper total over AppResult<unknown>.
  const data = (result.data ?? {}) as Partial<SemanticSearchData>;
  const passages = Array.isArray(data.passages) ? data.passages : [];
  const tz = timeContext?.timezone;

  const summary = {
    type: "text" as const,
    text: `Found ${passages.length} passage${passages.length === 1 ? "" : "s"} for: ${JSON.stringify(query)}`,
  };

  const textBlocks = passages.map((p) => ({ type: "text" as const, text: p.text }));

  // One unified per-passage citation (same McpCitation shape as the other tools), so a
  // client sees one consistent attribution everywhere. The passage text IS the snippet.
  const citations = passages.map((p) =>
    toMcpCitation({ id: p.chunkId, statement: p.text, breadcrumb: p.citation, occurredAt: p.occurredAt }, tz),
  );
  const links = citations
    .map((c) => citationResourceLink(c))
    .filter((link): link is NonNullable<typeof link> => link !== null);

  return {
    content: [summary, ...textBlocks, ...links],
    structuredContent: {
      passages: passages.map((p) => {
        const occurredAt = toIso(p.occurredAt);
        return {
          chunkId: p.chunkId,
          text: p.text,
          score: p.score,
          sourceType: p.sourceType,
          occurredAt,
          // Localized display alongside the UTC instant (only when a tz was supplied).
          ...(tz ? { occurredAtLocal: localizeIso(occurredAt, tz) } : {}),
          breadcrumb: asBreadcrumb(p.citation),
        };
      }),
      citations,
      freshness: data.freshness ?? null,
    },
  };
}
