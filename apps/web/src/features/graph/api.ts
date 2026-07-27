/**
 * Typed facade over the generated client for GET /brain/graph.
 *
 * The request itself is the generated `getBrainGraph` (services/generated).
 * This module only re-exports it with graph-local type aliases, and narrows
 * the generated `breadcrumb?: unknown` field into the concrete breadcrumb
 * shape the UI renders ({ provider, externalId, permalink? }). Keeping the
 * narrowing here gives the feature one seam for API types and lets tests
 * mock "@/features/graph/api" without touching the generated client.
 *
 * No em dashes (CLAUDE.md).
 */

import type * as ApiTypes from "@/services/generated/api-types";

export { getBrainGraph } from "@/services/generated/api-client";

export type BrainGraph = ApiTypes.BrainGraph;
export type GraphNode = BrainGraph["nodes"][number];
export type GraphEdge = BrainGraph["edges"][number];

export interface GraphBreadcrumb {
  provider: string;
  externalId: string;
  permalink?: string;
}

/** Narrow the generated `breadcrumb?: unknown` into a renderable breadcrumb. */
export function toGraphBreadcrumb(value: unknown): GraphBreadcrumb | null {
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.provider !== "string" || typeof rec.externalId !== "string") return null;
  return {
    provider: rec.provider,
    externalId: rec.externalId,
    permalink: typeof rec.permalink === "string" ? rec.permalink : undefined,
  };
}
