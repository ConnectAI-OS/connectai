// The S3 recall orchestrator: hybrid raw retrieval -> ACT-R re-rank (+ access
// write-back) -> spreading-activation graph enrichment. This is the body behind
// the `semantic_search` tool under governed-raw.
//
// Flow:
//   1. hybridSearch: raw-only dense + lexical, RRF-fused, deduped per episode.
//   2. ACT-R re-rank: blend each candidate's semantic similarity with its
//      recency/frequency memory activation; write back accessCount + lastAccessedAt
//      on the retrieved chunks (so the next retrieval sees a fresher signal).
//   3. Spreading activation: from the fused candidates' episodes, pull in linked
//      raw chunks (shared participant / entity-edge bridge) that ranked below the
//      cutoff. These are appended AFTER the directly-retrieved set (associative
//      recall is supplementary, never outranks a direct hit).
//
// TENANCY: hybridSearch + spreadingActivation each hand-scope workspaceId in their
// raw SQL; the ACT-R write-back is workspace-scoped. workspaceId is threaded, never
// from model text.

import { prisma, type PrismaClient } from "@connectai/database";
import {
  hybridSearch,
  type HybridSearchArgs,
  type QueryEmbedder,
  type RetrievedPassage,
} from "./hybrid-search.js";
import { actrRerank, loadActrMeta, recordChunkAccess } from "./actr-rerank.js";
import { spreadingActivation } from "./spreading-activation.js";
import { reinforceEdges, traversedEdgeIds } from "./edge-reinforce.js";

const defaultQueryEmbedderUnset = undefined;

export interface RecallOptions {
  /** Disable the spreading-activation graph enrichment (e.g. a pure-hybrid path). */
  readonly disableSpreading?: boolean;
  /** Disable the ACT-R access write-back (e.g. a read-only probe). */
  readonly disableWriteBack?: boolean;
  /** Disable the S4 EntityEdge reinforce write-back (e.g. a read-only probe). */
  readonly disableReinforce?: boolean;
}

/**
 * Run the full S3 recall pipeline for a workspace and return the ranked raw
 * passages (direct hits first, graph-linked supplements after). `now` is injected
 * so tests are deterministic.
 */
export async function recall(
  workspaceId: string,
  args: HybridSearchArgs,
  client: PrismaClient = prisma,
  embedder?: QueryEmbedder,
  opts: RecallOptions = {},
  now: Date = new Date(),
): Promise<RetrievedPassage[]> {
  const topK = args.topK ?? 8;

  // NOTE(S3): the over-fetch window is topK*3 and ACT-R then slices the top topK.
  // This CAN drop a cold top-similarity chunk if enough frequently-accessed
  // near-cutoff chunks (within the topK*3 window) outscore it on the blended
  // 0.7*sim + 0.3*sigma(B) score. That is BY DESIGN: ACT-R deliberately reorders
  // near-equal-similarity candidates by recency/frequency, and the effect is bounded
  // by the over-fetch window (a chunk far below the window was never a candidate).
  // 1. Hybrid raw retrieval (over-fetch a little so ACT-R has room to reorder).
  const hybrid = await hybridSearch(
    workspaceId,
    { ...args, topK: Math.max(topK * 3, topK) },
    client,
    embedder ?? defaultQueryEmbedderUnset!,
  );

  // 2. ACT-R re-rank over the hybrid candidates, blending similarity with the
  //    chunk's recency/frequency activation.
  const meta = await loadActrMeta(client, workspaceId, hybrid.map((p) => p.chunkId));
  const reranked = actrRerank(
    hybrid.map((p) => ({
      chunkId: p.chunkId,
      sim: p.sim,
      accessCount: meta.get(p.chunkId)?.accessCount ?? 0,
      lastAccessedAt: meta.get(p.chunkId)?.lastAccessedAt ?? null,
    })),
    now,
  );
  const byChunk = new Map(hybrid.map((p) => [p.chunkId, p]));
  const direct: RetrievedPassage[] = reranked
    .slice(0, topK)
    .map((r) => {
      const p = byChunk.get(r.chunkId)!;
      return { ...p, score: r.finalScore };
    });

  // ACT-R access write-back on the surfaced chunks (best-effort, workspace-scoped).
  // FIRE-AND-FORGET (S3 perf): the ACT-R counter is a SOFT signal, so we do NOT
  // await it on the read path (awaiting added a write round-trip to read p50).
  // recordChunkAccess already swallows its own errors (try/catch), but we also
  // attach a .catch() so an unhandled rejection from the floating promise can never
  // crash the process or trip the no-floating-promise lint. Eventual is fine.
  if (!opts.disableWriteBack) {
    void recordChunkAccess(client, workspaceId, direct.map((p) => p.chunkId), now).catch(
      () => {
        /* soft signal: a write-back failure must never affect the read */
      },
    );
  }

  // 3. Spreading activation: pull in graph-linked raw chunks below the cutoff.
  if (opts.disableSpreading) return direct;
  const seedEpisodeIds = Array.from(new Set(direct.map((p) => p.episodeId)));
  const directChunkIds = new Set(direct.map((p) => p.chunkId));
  const linked = await spreadingActivation(client, workspaceId, {
    seedEpisodeIds,
    excludeChunkIds: direct.map((p) => p.chunkId),
    limit: topK,
  });
  const supplements: RetrievedPassage[] = linked
    .filter((l) => !directChunkIds.has(l.chunkId))
    .map((l) => ({
      chunkId: l.chunkId,
      text: l.rawText,
      // Graph-linked supplements score below the lowest direct hit so they never
      // outrank a directly-retrieved passage.
      score: l.activation * 0,
      sourceType: l.provider,
      occurredAt: l.occurredAt,
      citation: l.breadcrumb,
      episodeId: l.episodeId,
      sim: 0,
    }));

  // S4 EDGE REINFORCE (the graph self-tunes). The supplements above were pulled in
  // by spreading activation; the entity-bridge (bridge-2) edges that bridged a seed
  // episode to a surfaced linked episode are exactly the links this recall TRAVERSED.
  // Reinforce them: bump weight (bounded) + stamp lastReinforcedAt, so the next
  // spreading activation reads a stronger conductance on the links the loop uses
  // (Hebbian: edges that fire together wire together). Hooked here, AFTER the result
  // is assembled, so it never gates the returned passages.
  //
  // FIRE-AND-FORGET (S4 perf, mirrors the S3 accessCount write-back at recordChunkAccess
  // above): the reinforce is a SOFT learning signal, so we do NOT await it on the read
  // path (awaiting would add a discover + write round-trip to recall p50). The whole
  // void chain attaches a .catch() so a floating-promise rejection can never crash the
  // process or trip the no-floating-promise lint. Eventual is fine.
  if (!opts.disableReinforce && supplements.length > 0) {
    const linkedEpisodeIds = Array.from(new Set(supplements.map((s) => s.episodeId)));
    void traversedEdgeIds(client, workspaceId, seedEpisodeIds, linkedEpisodeIds)
      .then((edgeIds) =>
        edgeIds.length > 0 ? reinforceEdges(client, workspaceId, edgeIds, now) : 0,
      )
      .catch(() => {
        /* soft signal: a reinforce failure must never affect the read */
      });
  }

  return [...direct, ...supplements];
}
