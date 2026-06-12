// recent_activity tool body (CON-26: broad-temporal recency digest).
//
// A broad, anchorless temporal question ("What has changed across the company recently that I
// should know about?", "what's new", "catch me up") has NO entity/keyword anchor, so the
// semantic_search ANN leg returns no candidate passages and the router takes the no-grounding
// decline ("I don't have anything connected about that yet."). The underlying episodes exist; the
// query CLASS is the gap, not the data.
//
// This tool answers the recency question DIRECTLY, distinct from semantic ANN and from
// whats_changed: it scans the durable raw substrate (Chunk over Episode) ordered by item time
// (Episode.occurredAt) DESCENDING and returns the most recent passages, one per episode, as
// citations the compose model can synthesize into a "here is what changed lately" digest. Unlike
// whats_changed (which keys on the transaction-time BrainFact layer, and is empty until synthesis
// has produced facts), this reads the raw chunks that ingestion always populates, so it grounds a
// recency answer the moment any source is connected.
//
// It is NOT in the classifier vocabulary (QUERY_TOOL_NAMES). The router dispatches it
// deterministically as a FALLBACK when a broad-temporal query grounded nothing, so it never
// perturbs the local model's routing on the blessed demo scenarios. Scope is read from
// ctx.workspaceId (NEVER a model arg, SR-1); RLS + the explicit workspaceId predicate keep it
// tenant-isolated. Governed-raw (.claude/rules/database.md section 2): the returned statement is the
// durable Chunk.rawText (the same owner-facing grounding semantic_search returns), wrapped as
// untrusted DATA by the router's BEGIN/END EVIDENCE fence.

import { ok, err } from "@connectai/result";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { recentActivitySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

/** Parse an optional ISO bound; an unparseable value is treated as absent (no narrowing). */
function parseBound(v: string | undefined): Date | undefined {
  if (typeof v !== "string") return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : new Date(t);
}

export const recentActivityToolBody: ToolMetadata = defineTool({
  name: "recent_activity",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Recency digest: the most recent items across all connected sources, one per episode, for a broad temporal question (what changed recently / what's new). Returns ranked-by-time passages with citations and a freshness stamp.",
  inputSchema: recentActivitySchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    try {
      const client = getQueryPrisma();
      const since = parseBound(input.since);
      const until = parseBound(input.until);
      const limit = input.limit ?? 12;

      const occurredAt: { gte?: Date; lte?: Date } = {};
      if (since) occurredAt.gte = since;
      if (until) occurredAt.lte = until;

      // Over-fetch (one episode can produce several chunks) so the per-episode dedupe below still
      // yields up to `limit` distinct episodes. Order by item time DESC (most recent first), then
      // seq ASC so the representative chunk per episode is its opening window.
      const rows = await client.chunk.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          purgedAt: null,
          rawText: { not: null },
          ...(since || until ? { episode: { occurredAt } } : {}),
        },
        select: {
          id: true,
          rawText: true,
          derivedText: true,
          breadcrumb: true,
          episodeId: true,
          episode: { select: { occurredAt: true, provider: true } },
        },
        orderBy: [{ episode: { occurredAt: "desc" } }, { seq: "asc" }],
        take: Math.max(limit * 4, limit),
      });

      // One passage per episode (the most recent chunk of each), preserving the time-desc order.
      const seen = new Set<string>();
      const passages: {
        chunkId: string;
        text: string;
        sourceType: string;
        occurredAt: Date;
        citation: unknown;
      }[] = [];
      for (const r of rows) {
        if (seen.has(r.episodeId)) continue;
        seen.add(r.episodeId);
        passages.push({
          chunkId: r.id,
          text: r.rawText ?? r.derivedText,
          sourceType: r.episode.provider,
          occurredAt: r.episode.occurredAt,
          citation: r.breadcrumb,
        });
        if (passages.length >= limit) break;
      }

      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      const citations: ToolCitation[] = passages.map((p) => ({
        id: p.chunkId,
        statement: p.text,
        breadcrumb: p.citation,
        occurredAt: p.occurredAt.toISOString(),
      }));
      return ok({
        passages: passages.map((p) => ({
          chunkId: p.chunkId,
          text: p.text,
          sourceType: p.sourceType,
          occurredAt: p.occurredAt,
          citation: p.citation,
        })),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "RECENT_ACTIVITY_FAILED",
        message: "Recency digest failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
