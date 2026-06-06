// PARENT RETRIEVAL (S8, .claude/rules/database.md section 2 + S7-S8-parent-retrieval.md).
//
// "Search small, answer big." Recall ranks + dedupes to ONE best chunk per episode (precision lives
// in small chunks), but a deep question about a single email ("what did THIS email say about X") is
// answered by a SPECIFIC chunk of that email, which per-episode dedupe would discard. So once an
// episode is selected, we expand it to its most QUERY-RELEVANT chunks (by cosine similarity to the
// query, NOT by adjacency to the matched chunk), reassembled in seq order (Chunk.seq, S7), bounded by
// caps so a long newsletter cannot flood the compose evidence.
//
// Adjacency windowing was the first design and it FAILED on a real long email: the best-matching
// chunk (the dedupe anchor) sat at seq 10 while the answer span ("left forearm") sat at seq 0-1, so a
// hit-centered window missed it. Selecting by similarity instead pulls in the answer chunk (it is the
// 2nd-most-similar chunk in the whole corpus) regardless of its seq distance from the anchor.
//
// The matched chunk stays the citation ANCHOR (its id is unchanged), so the router's deterministic
// faithfulness gate is untouched: the writer echoes one short anchor per email, not many long cuids.
// Only the passage TEXT grows to the relevant neighborhood.
//
// No em dashes (CLAUDE.md).

import { Prisma, EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import type { RetrievedPassage } from "./hybrid-search.js";

/** Bound the reassembled parent so one long episode cannot dominate the compose evidence. */
export const PARENT_MAX_CHUNKS = 8;
export const PARENT_MAX_CHARS = 6000;

export interface ParentCaps {
  readonly maxChunks: number;
  readonly maxChars: number;
}

const DEFAULT_CAPS: ParentCaps = { maxChunks: PARENT_MAX_CHUNKS, maxChars: PARENT_MAX_CHARS };

/** A chunk with its in-episode order, raw text, and cosine DISTANCE to the query (smaller = closer). */
export interface ScoredChunk {
  readonly id: string;
  readonly seq: number;
  readonly rawText: string;
  readonly distance: number;
}

/**
 * PURE. Choose the most query-relevant chunks of an episode (smallest distance first) until either
 * cap is hit, then return them in SEQ order (so the reassembled text reads in document order). The
 * `anchorId` chunk (the matched hit that became this episode's citation) is ALWAYS included, so the
 * cited passage's own text is never dropped from the reassembled parent (the id and the text stay
 * consistent). After the anchor, the most-similar chunks fill the remaining budget. This is robust to
 * the answer span sitting far (in seq) from the best-matching chunk. With ties on distance the sort is
 * stable, and the final output is always seq-ordered.
 */
export function selectRelevantChunks(
  chunks: readonly ScoredChunk[],
  caps: ParentCaps = DEFAULT_CAPS,
  anchorId?: string,
): ScoredChunk[] {
  if (chunks.length === 0) return [];
  const picked: ScoredChunk[] = [];
  const pickedIds = new Set<string>();
  let chars = 0;
  // Force-include the anchor first so the citation's text is always present in the parent.
  const anchor = anchorId ? chunks.find((c) => c.id === anchorId) : undefined;
  if (anchor) {
    picked.push(anchor);
    pickedIds.add(anchor.id);
    chars = anchor.rawText.length;
  }
  const bySimilarity = [...chunks].sort((a, b) => a.distance - b.distance);
  for (const c of bySimilarity) {
    if (picked.length >= caps.maxChunks) break;
    if (pickedIds.has(c.id)) continue;
    const wouldBe = chars + c.rawText.length;
    // Always keep the first chunk; for the rest, skip any that would blow the char budget (a later,
    // smaller but still-relevant chunk may still fit).
    if (picked.length > 0 && wouldBe > caps.maxChars) continue;
    picked.push(c);
    pickedIds.add(c.id);
    chars = wouldBe;
  }
  return picked.sort((a, b) => a.seq - b.seq);
}

/** PURE. Reassemble a seq-ordered selection into one parent text (blank line between chunks). */
export function reassembleParent(selection: readonly ScoredChunk[]): string {
  return selection.map((c) => c.rawText).join("\n\n");
}

/** Serialize a query vector into the pgvector text literal, asserting the pinned dimension (matches
 * hybridSearch's guard) so a wrong-width vector fails loudly here rather than as an opaque pgvector
 * "different vector dimensions" error deep in the $queryRaw. */
function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIM) {
    throw new Error(
      `expandPassagesToParent: query embedding has ${vector.length} dims but the pinned dim is ${EMBEDDING_DIM}`,
    );
  }
  return `[${vector.join(",")}]`;
}

/**
 * Expand each passage's TEXT to its parent episode (the episode's most query-relevant raw chunks,
 * reassembled in seq order). One workspace-scoped raw query fetches every candidate episode's chunks
 * with their cosine distance to `queryVector` (raw SQL hand-scopes workspaceId, consistent with
 * hybridSearch; the vector is bound as a literal exactly as the dense leg does). A passage whose
 * episode has 0 or 1 raw chunk is returned UNCHANGED. The chunkId / episodeId / citation / score /
 * sim are preserved; only `text` becomes the relevant parent neighborhood.
 */
export async function expandPassagesToParent(
  client: PrismaClient,
  workspaceId: string,
  passages: readonly RetrievedPassage[],
  queryVector: readonly number[],
  caps: ParentCaps = DEFAULT_CAPS,
): Promise<RetrievedPassage[]> {
  if (passages.length === 0) return [...passages];
  const episodeIds = Array.from(new Set(passages.map((p) => p.episodeId)));
  const vectorLiteral = toVectorLiteral(queryVector);

  // Fetch the candidate episodes' raw chunks with their cosine distance to the query. This is an EXACT
  // filter-scan: the WHERE is `episodeId IN (...)` (the deduped, <= topK selected episodes), and the
  // distance is projected for the JS ranking below. We deliberately do NOT add `ORDER BY (vector <=> ..)`
  // here: that turns the filtered scan into a pgvector HNSW ANN search whose post-filter can
  // intermittently return ZERO of an episode's chunks under concurrent index load (observed as a flaky
  // empty result). The per-row distance compute is bounded by an episode's chunk count (small at mailbox
  // scale); selectRelevantChunks applies the maxChunks / maxChars caps in JS, so a long newsletter never
  // dominates the compose evidence even though all its chunks are fetched here.
  const rows = await client.$queryRaw<
    Array<{ id: string; episodeId: string; seq: number; rawText: string; distance: number }>
  >(Prisma.sql`
    SELECT
      "Chunk"."id"         AS "id",
      "Chunk"."episodeId"  AS "episodeId",
      "Chunk"."seq"        AS "seq",
      "Chunk"."rawText"    AS "rawText",
      ("Embedding"."vector" <=> ${vectorLiteral}::vector) AS "distance"
    FROM "Chunk"
    JOIN "Embedding" ON "Embedding"."chunkId" = "Chunk"."id"
    WHERE "Chunk"."workspaceId" = ${workspaceId}
      AND "Chunk"."episodeId" IN (${Prisma.join(episodeIds)})
      AND "Chunk"."rawText" IS NOT NULL
      AND "Embedding"."embeddingSource" = 'raw'
  `);

  const byEpisode = new Map<string, ScoredChunk[]>();
  for (const r of rows) {
    const arr = byEpisode.get(r.episodeId) ?? [];
    arr.push({ id: r.id, seq: r.seq, rawText: r.rawText ?? "", distance: Number(r.distance) });
    byEpisode.set(r.episodeId, arr);
  }

  return passages.map((p) => {
    const chunks = byEpisode.get(p.episodeId);
    if (!chunks || chunks.length <= 1) return p;
    // Anchor on the matched chunk (p.chunkId) so its cited text is always part of the reassembled
    // parent, even when it is not among the top-maxChunks by cosine similarity (it may be a lexical/RRF
    // winner). selectRelevantChunks force-includes the anchor before filling the rest by similarity.
    const anchor = chunks.find((c) => c.id === p.chunkId) ? p.chunkId : undefined;
    const selection = selectRelevantChunks(chunks, caps, anchor);
    if (selection.length <= 1) return p;
    return { ...p, text: reassembleParent(selection) };
  });
}
