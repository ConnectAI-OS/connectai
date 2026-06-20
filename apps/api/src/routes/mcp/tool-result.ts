// Generic MCP CallToolResult mappers for the M3 read-only primitives.
//
// Every query tool returns { <payload>, citations: [{ statement, breadcrumb }],
// freshness }. The generic mapper surfaces the full payload as structuredContent
// (typed JSON for the agent), a one-line text summary, and one resource_link per
// citation breadcrumb (the click-back). A failed or thrown dispatch maps to a
// generic in-band error (no internal detail crosses the boundary). No em dashes
// (CLAUDE.md).

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppResult } from "../../application/result.js";
import { type ResourceLinkBlock } from "./breadcrumb.js";
import { toMcpCitation, citationResourceLink, type McpCitation } from "./citation.js";
import type { TimeContext } from "./time-context.js";

/** The generic in-band tool error (no internal message / code / detail leaks). */
export function unavailableResult(): CallToolResult {
  return {
    content: [
      { type: "text", text: "This request is temporarily unavailable for this workspace. Please try again." },
    ],
    isError: true,
  };
}

/** Normalize a tool's raw `citations[]` into the shared per-row McpCitation shape. */
export function normalizeCitations(citations: unknown, timezone?: string): McpCitation[] {
  if (!Array.isArray(citations)) return [];
  return citations.map((c) => {
    const cc = (c ?? {}) as { id?: unknown; statement?: unknown; breadcrumb?: unknown; occurredAt?: unknown };
    return toMcpCitation(
      {
        ...(typeof cc.id === "string" ? { id: cc.id } : {}),
        statement: typeof cc.statement === "string" ? cc.statement : "",
        breadcrumb: cc.breadcrumb,
        ...(typeof cc.occurredAt === "string" || cc.occurredAt instanceof Date
          ? { occurredAt: cc.occurredAt }
          : {}),
      },
      timezone,
    );
  });
}

function citationLinks(citations: McpCitation[]): ResourceLinkBlock[] {
  return citations
    .map((c) => citationResourceLink(c))
    .filter((link): link is ResourceLinkBlock => link !== null);
}

/**
 * Map a query-primitive tool result ({ <payload>, citations, freshness }) to a
 * CallToolResult: the payload as structuredContent (with citations normalized to the
 * shared per-row McpCitation shape) + a summary + one resource_link per cited source.
 */
export function toGenericToolResult(
  label: string,
  result: AppResult<unknown>,
  timeContext?: TimeContext,
): CallToolResult {
  if (!result.ok) return unavailableResult();
  // `retryFeedback` (S3) is a ROUTER-INTERNAL field: the structured_query compile cause, fed back
  // to the builder model only. It must not cross the MCP boundary to an external client (no internal
  // detail leaks, tool-result.ts header), so strip it from the surfaced structuredContent.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-to-omit: strips retryFeedback from `data`
  const { retryFeedback: _internalRetryFeedback, ...data } = (result.data ?? {}) as Record<string, unknown>;
  const citations = normalizeCitations(data["citations"], timeContext?.timezone);
  const links = citationLinks(citations);
  return {
    content: [
      { type: "text", text: `${label}: ${links.length} cited result${links.length === 1 ? "" : "s"}.` },
      ...links,
    ],
    // Surface the normalized per-row citations so a structured client sees one consistent
    // attribution shape across every tool (only present when the tool returned citations).
    structuredContent: data["citations"] === undefined ? data : { ...data, citations },
  };
}
