/**
 * TEMPORARY typed shim for GET /brain/graph.
 *
 * The API worker is building this route in a parallel worktree; at integration
 * this file is REPLACED by the generated client (services/generated/api-client
 * + api-types) and callers swap their imports. The shapes below are hand-typed
 * to the frozen contract so the swap is mechanical. Do not add logic here.
 *
 * No em dashes (CLAUDE.md).
 */

import { apiRequest } from "@/services/api";

export interface GraphBreadcrumb {
  provider: string;
  externalId: string;
  permalink?: string;
}

export interface GraphNode {
  id: string;
  type: "entity" | "episode" | "fact";
  label: string;
  kind: string;
  provider: string | null;
  occurredAt: string | null;
  weight: number;
  factCount: number;
  breadcrumb: GraphBreadcrumb;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: string;
  weight: number;
}

export interface BrainGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

export function getBrainGraph(
  params: { q?: string; seed?: string } = {},
  opts: { signal?: AbortSignal } = {},
): Promise<BrainGraph> {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.seed) search.set("seed", params.seed);
  const qs = search.toString();
  return apiRequest<BrainGraph>(`/brain/graph${qs ? `?${qs}` : ""}`, {
    method: "GET",
    signal: opts.signal,
  });
}
