// Reciprocal Rank Fusion (RRF) for hybrid retrieval (TASK-7, M2).
//
// RRF fuses several independently-ranked candidate lists into one ranking by
// summing 1 / (k + rank) over the lists a candidate appears in. It fuses by
// RANK, not by score, so the dense leg (cosine DISTANCE, smaller is closer) and
// the lexical leg (ts_rank, larger is better) need no cross-scale
// normalization: each leg is sorted into its own rank order BEFORE it reaches
// here, and RRF only ever reads the position. This is the MVP-0 fusion choice
// (a learned/weighted blend and a cross-encoder rerank are flagged follow-ons,
// NOT built here).
//
// Pure + DB-free + unit-testable: the caller (hybrid-search.ts) runs the two
// DB legs, turns each into an ordered id list, and hands them here. A candidate
// ranked high in BOTH legs accumulates two contributions and so outranks one
// ranked high in only one leg, which is the whole point of fusing.

/** One ranked list: candidate ids in descending relevance order (best first). */
export type RankedList = readonly string[];

export interface RrfOptions {
  /**
   * The RRF dampening constant. The canonical default is 60 (Cormack et al.):
   * large enough that the top few ranks do not dominate by an extreme margin,
   * small enough that rank still matters. Lower k sharpens the top of the list.
   */
  readonly k?: number;
  /** Truncate the fused result to this many ids. Omitted = no truncation. */
  readonly topK?: number;
}

export interface FusedCandidate {
  readonly id: string;
  readonly score: number;
}

/**
 * Fuse ranked lists with Reciprocal Rank Fusion.
 *
 * For each list, the element at position `i` (0-based) has rank `i`, so its
 * contribution is `1 / (k + i)`. A candidate's fused score is the SUM of its
 * contributions across every list it appears in (absence from a list adds
 * nothing). Ties in the summed score are broken deterministically by the order
 * of first appearance, so the fusion is stable for a given input.
 *
 * Deduplicates by id. Sorts descending by fused score. Truncates to `topK`.
 */
export function reciprocalRankFusion(
  lists: readonly RankedList[],
  options: RrfOptions = {},
): FusedCandidate[] {
  const k = options.k ?? 60;
  if (k <= 0) {
    throw new Error(`reciprocalRankFusion: k must be > 0 (got ${k})`);
  }

  const scoreById = new Map<string, number>();
  // First-appearance index for a stable tie-break (insertion order of a Map is
  // preserved, so we capture the order here and rely on a stable sort below).
  const firstSeen = new Map<string, number>();
  let order = 0;

  for (const list of lists) {
    for (let rank = 0; rank < list.length; rank++) {
      const id = list[rank];
      if (id === undefined) continue;
      const contribution = 1 / (k + rank);
      scoreById.set(id, (scoreById.get(id) ?? 0) + contribution);
      if (!firstSeen.has(id)) {
        firstSeen.set(id, order++);
      }
    }
  }

  const fused: FusedCandidate[] = Array.from(scoreById, ([id, score]) => ({
    id,
    score,
  }));

  fused.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Stable, deterministic tie-break: earlier first-appearance wins.
    return (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0);
  });

  if (options.topK !== undefined && options.topK >= 0) {
    return fused.slice(0, options.topK);
  }
  return fused;
}
