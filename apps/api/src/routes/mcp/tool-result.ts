// Generic MCP CallToolResult mappers for the M3 primitives + ask.
//
// Every query tool returns { <payload>, citations: [{ statement, breadcrumb }],
// freshness }. The generic mapper surfaces the full payload as structuredContent
// (typed JSON for the agent), a one-line text summary, and one resource_link per
// citation breadcrumb (the click-back). `ask` returns a RoutedResult (a composed
// answer + citations). A failed or thrown dispatch maps to a generic in-band error
// (no internal detail crosses the boundary). No em dashes (CLAUDE.md).

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppResult } from "../../application/result.js";
import { breadcrumbResourceLink, type ResourceLinkBlock } from "./breadcrumb.js";

/** The generic in-band tool error (no internal message / code / detail leaks). */
export function unavailableResult(): CallToolResult {
  return {
    content: [
      { type: "text", text: "This request is temporarily unavailable for this workspace. Please try again." },
    ],
    isError: true,
  };
}

function citationLinks(citations: unknown): ResourceLinkBlock[] {
  if (!Array.isArray(citations)) return [];
  return citations
    .map((c) => {
      const cc = (c ?? {}) as { statement?: unknown; breadcrumb?: unknown };
      const desc = typeof cc.statement === "string" ? cc.statement : "";
      return breadcrumbResourceLink(cc.breadcrumb, desc);
    })
    .filter((link): link is ResourceLinkBlock => link !== null);
}

/**
 * Map a query-primitive tool result ({ <payload>, citations, freshness }) to a
 * CallToolResult: the payload as structuredContent + a summary + citation links.
 */
export function toGenericToolResult(label: string, result: AppResult<unknown>): CallToolResult {
  if (!result.ok) return unavailableResult();
  const data = (result.data ?? {}) as Record<string, unknown>;
  const links = citationLinks(data["citations"]);
  return {
    content: [
      { type: "text", text: `${label}: ${links.length} cited result${links.length === 1 ? "" : "s"}.` },
      ...links,
    ],
    structuredContent: data,
  };
}

/** Map a routeAndAnswer RoutedResult to a CallToolResult (answer text + links). */
export function toAskResult(result: AppResult<unknown>): CallToolResult {
  if (!result.ok) return unavailableResult();
  const r = (result.data ?? {}) as Record<string, unknown>;
  const answer = typeof r["answer"] === "string" ? r["answer"] : "";
  const links = citationLinks(r["citations"]);
  return {
    content: [{ type: "text", text: answer }, ...links],
    structuredContent: r,
  };
}
