// semantic_search tool body (M2; S3 governed-raw recall). Wraps the S3 RECALL
// pipeline: workspace-scoped raw-only hybrid retrieval (dense pgvector HNSW over
// embeddingSource='raw' + lexical FTS over Chunk.rawText, RRF-fused) -> ACT-R
// recency/frequency re-rank (+ access write-back) -> spreading-activation graph
// enrichment. Returns ranked RAW passages, each with a chunk-id + breadcrumb
// citation, plus the freshness stamp.
//
// Scope is read from ctx.workspaceId (NEVER a model arg, SR-1). The free-text
// `query` is the owner's text; the tool-bus persistence redactor (mirrored in
// index.ts registration) replaces it with a sentinel before any ledger hash.

import { ok, err } from "@connectai/result";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { recall } from "../../retrieval/recall.js";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma, getQueryEmbedder } from "./runtime-deps.js";
import {
  semanticSearchSchema,
  QUERY_AUDIT,
  BRAIN_READ,
} from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const semanticSearchToolBody: ToolMetadata = defineTool({
  name: "semantic_search",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Find the most relevant derived content across all connected sources for a natural-language query. Returns ranked passages with citations and a freshness stamp.",
  inputSchema: semanticSearchSchema,
  audit: QUERY_AUDIT,
  persistence: {
    // Mirror the tool-bus redactor: the owner's free-text search phrase is
    // replaced by a sentinel before any ledger hash (a fresh allow-listed
    // object, no spread, so no model-attached key passes through).
    input: (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      return {
        query: "[REDACTED:search-query]",
        topK: i["topK"] ?? null,
        sourceTypes: i["sourceTypes"] ?? null,
        dateFrom: i["dateFrom"] ?? null,
        dateTo: i["dateTo"] ?? null,
      };
    },
  },
  requiresApproval: false,
  execute: async (input, ctx) => {
    try {
      const client = getQueryPrisma();
      const passages = await recall(
        ctx.workspaceId,
        {
          query: input.query,
          topK: input.topK,
          sourceTypes: input.sourceTypes,
          dateFrom: input.dateFrom,
          dateTo: input.dateTo,
        },
        client,
        getQueryEmbedder(),
      );
      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      const citations: ToolCitation[] = passages.map((p) => ({
        id: p.chunkId,
        statement: p.text,
        breadcrumb: p.citation,
        // S4: carry the passage's occurrence time so a listing answer can state each item's TIME.
        ...(p.occurredAt ? { occurredAt: p.occurredAt.toISOString() } : {}),
        // S3: carry the dense cosine similarity as inert retrieval metadata (the router no longer gates
        // on it; the thin-relevance floor was removed, see relevance-floor-llm-arbiter/DESIGN.md).
        ...(typeof p.sim === "number" ? { relevance: p.sim } : {}),
      }));
      return ok({
        passages: passages.map((p) => ({
          chunkId: p.chunkId,
          text: p.text,
          score: p.score,
          sourceType: p.sourceType,
          occurredAt: p.occurredAt,
          citation: p.citation,
        })),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "SEMANTIC_SEARCH_FAILED",
        message: "Hybrid retrieval failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
