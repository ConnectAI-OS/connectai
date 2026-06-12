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
  // `retryFeedback` (S3) is a ROUTER-INTERNAL field: the structured_query compile cause, fed back
  // to the builder model only. It must not cross the MCP boundary to an external client (no internal
  // detail leaks, tool-result.ts header), so strip it from the surfaced structuredContent.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-to-omit: strips retryFeedback from `data`
  const { retryFeedback: _internalRetryFeedback, ...data } = (result.data ?? {}) as Record<string, unknown>;
  const links = citationLinks(data["citations"]);
  return {
    content: [
      { type: "text", text: `${label}: ${links.length} cited result${links.length === 1 ? "" : "s"}.` },
      ...links,
    ],
    structuredContent: data,
  };
}

/**
 * Map a routeAndAnswer RoutedResult to a CallToolResult (answer text + links).
 *
 * rawEgress (M4): `ask` routes through semantic_search internally, so its
 * citations[].statement is the RAW Chunk.rawText. When rawEgress is false, those
 * raw bodies are WITHHELD (the breadcrumb links are kept). The composed `answer`
 * itself is ConnectAI's derived synthesis (the derived layer, egress-allowed under
 * database.md section 2); the residual risk that the compose model echoes a raw
 * sentence verbatim is the pre-existing GA-hardening item (route compose to the
 * local model), not introduced here.
 */
export function toAskResult(result: AppResult<unknown>, rawEgress = true): CallToolResult {
  if (!result.ok) return unavailableResult();
  const r = (result.data ?? {}) as Record<string, unknown>;
  const answer = typeof r["answer"] === "string" ? r["answer"] : "";
  const rawCitations = Array.isArray(r["citations"]) ? r["citations"] : [];

  // S4: a clarify carries its bounded question in `answer`; surface the option labels in the text too so
  // the external MCP agent (which owns cross-turn, per the non-goal) can present the choice and decide
  // whether to resume or re-ask. The full chips stay in structuredContent (spread below). One clarify per
  // `ask` call; cross-call bounding is the external agent's job (ask is stateless). Loop-only; oneshot
  // ask never clarifies.
  const options = Array.isArray(r["options"]) ? r["options"] : [];
  const optionLabels =
    r["clarifying"] === true
      ? options.map((o) => (o as { label?: unknown } | null)?.["label"]).filter((l): l is string => typeof l === "string")
      : [];
  const baseText = optionLabels.length > 0 ? `${answer}\nOptions: ${optionLabels.join(", ")}` : answer;
  // S3 (D1): a best-effort-with-caveat answer carries the caveat in structuredContent (spread below) AND
  // PREFIXED onto the human-readable text, so a text-only MCP agent (the common chat path) never loses
  // the load-bearing caveat. The "Best-effort answer" label is the non-color trust signal (design spec).
  const caveat = typeof r["caveat"] === "string" ? (r["caveat"] as string) : null;
  const text = caveat ? `Best-effort answer (caveat): ${caveat}\n\n${baseText}` : baseText;

  if (rawEgress) {
    return {
      content: [{ type: "text", text }, ...citationLinks(rawCitations)],
      structuredContent: { ...r, rawEgress: true },
    };
  }

  // Derived-only: drop the raw citation statements, keep the breadcrumb links.
  const links = rawCitations
    .map((c) => breadcrumbResourceLink((c as { breadcrumb?: unknown } | null)?.breadcrumb, "source"))
    .filter((link): link is ResourceLinkBlock => link !== null);
  const citationsNoRaw = rawCitations.map((c) => ({ breadcrumb: (c as { breadcrumb?: unknown } | null)?.breadcrumb }));
  return {
    content: [{ type: "text", text }, ...links],
    structuredContent: { ...r, citations: citationsNoRaw, rawEgress: false },
  };
}
