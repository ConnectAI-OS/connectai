// ACT-R recency / frequency re-rank over fused raw-recall candidates (S3, prism
// recall layer). database.md section 2 (ACT-R / graph metadata: lastAccessedAt,
// accessCount).
//
// The hybrid legs rank by semantic + lexical relevance only. ACT-R adds a
// memory-activation term so a chunk that is RECENT and FREQUENTLY accessed gets a
// lift over an equally-similar but cold chunk, the way human declarative memory
// surfaces recently/often-used items. The final score is a documented blend:
//
//     final = SIM_WEIGHT * sim + ACT_WEIGHT * sigma(B + S)
//
//   - sim: the candidate's semantic similarity in [0,1] (cosine-derived).
//   - B: base-level activation = ln( sum_i t_i^-DECAY ), the classic ACT-R
//     base-level learning equation over the chunk's access history. We do not keep
//     a full per-access timestamp log (that is a deferred upgrade, see NOTE), so we
//     APPROXIMATE the sum with `accessCount` presentations spread back from
//     `lastAccessedAt`: t is the age (in the configured time unit) of the last
//     access, and the count scales the activation. This is the standard
//     "optimized" ACT-R base-level approximation (Petrov 2006): given n accesses
//     whose most recent was at age t, B approximate ln( n / (1 - DECAY) * t^-DECAY )
//     = ln(n) - DECAY*ln(t) - ln(1 - DECAY).
//   - S: a spreading-activation context term. S3 keeps S = 0 at this seam (the
//     graph expansion is a SEPARATE module, spreading-activation.ts, that injects
//     its own candidates); the additive S slot is kept so a future pass can feed a
//     context boost in without changing the blend shape. NOTE(S3): S is wired as a
//     constant 0 here; graph context arrives as extra candidates, not as an S term.
//   - sigma: the logistic squashing function, so the activation term is bounded
//     [0,1] and cannot dominate the similarity term by an unbounded margin.
//
// WRITE-BACK: every chunk that is RETRIEVED (returned in the re-ranked set) has its
// `accessCount` incremented and `lastAccessedAt` stamped, so the next retrieval
// sees a fresher/more-frequent signal. The write-back is workspace-scoped and
// best-effort (a write-back failure must never fail the read).
//
// All tunables (DECAY, the blend weights, the time unit, the access half-life
// floor) are NAMED, DOCUMENTED constants here, tuned later on a recall sweep.

import { type PrismaClient } from "@connectai/database";

// ---------------------------------------------------------------------------
// Tunables (named + documented; tuned on a recall sweep, not guessed-final).
// ---------------------------------------------------------------------------

/** Blend weight on semantic similarity. */
export const SIM_WEIGHT = 0.7;
/** Blend weight on ACT-R memory activation. SIM_WEIGHT + ACT_WEIGHT = 1. */
export const ACT_WEIGHT = 0.3;
/**
 * ACT-R base-level DECAY exponent `d`. The canonical ACT-R default is 0.5
 * (forgetting goes as t^-0.5). Higher d forgets faster.
 */
export const DECAY = 0.5;
/**
 * The time UNIT for ages, in milliseconds. Ages younger than one unit are clamped
 * to one unit so ln(t) stays finite and a just-accessed chunk does not blow up to
 * +infinity activation. One hour is a reasonable unit for business recall.
 */
export const TIME_UNIT_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Inputs / outputs.
// ---------------------------------------------------------------------------

/** A candidate to re-rank: a chunk with its semantic similarity and ACT-R metadata. */
export interface ActrCandidate {
  readonly chunkId: string;
  /** Semantic similarity in [0,1] (e.g. 1 - cosineDistance). */
  readonly sim: number;
  /** The chunk's current access count (database.md section 2). */
  readonly accessCount: number;
  /** The chunk's last access instant, or null if never accessed. */
  readonly lastAccessedAt: Date | null;
}

export interface RerankedCandidate extends ActrCandidate {
  /** The ACT-R base-level activation B. */
  readonly baseLevel: number;
  /** The final blended score the re-rank sorts by. */
  readonly finalScore: number;
}

/** The logistic squashing function, mapping any real to (0,1). */
export function sigma(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/**
 * ACT-R base-level activation B for a chunk, using the optimized approximation:
 *   B = ln(n) - DECAY * ln(t)
 * where n is the access count (floored to 1 so a never-but-just-seen chunk still
 * contributes) and t is the age of the last access in TIME_UNIT_MS (floored to 1
 * unit). A chunk with no access history (accessCount 0, no lastAccessedAt) gets a
 * neutral floor of 0 (its sigma(B) = 0.5), so it is neither penalized nor lifted.
 */
export function baseLevelActivation(
  accessCount: number,
  lastAccessedAt: Date | null,
  now: Date,
): number {
  if (accessCount <= 0 || lastAccessedAt === null) return 0;
  const ageMs = Math.max(now.getTime() - lastAccessedAt.getTime(), TIME_UNIT_MS);
  const t = ageMs / TIME_UNIT_MS;
  const n = Math.max(accessCount, 1);
  return Math.log(n) - DECAY * Math.log(t);
}

/**
 * Re-rank fused candidates by the ACT-R blend. PURE (no DB): the caller supplies
 * the ACT-R metadata and `now`. Sorts descending by finalScore; ties broken by the
 * input order (stable) so the fusion order is the deterministic tie-break.
 */
export function actrRerank(
  candidates: readonly ActrCandidate[],
  now: Date = new Date(),
): RerankedCandidate[] {
  const scored = candidates.map((c, i) => {
    const B = baseLevelActivation(c.accessCount, c.lastAccessedAt, now);
    // S (spreading context) is 0 at this seam; see module NOTE(S3).
    const S = 0;
    const finalScore = SIM_WEIGHT * c.sim + ACT_WEIGHT * sigma(B + S);
    return { c, i, B, finalScore };
  });
  scored.sort((a, b) => {
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    return a.i - b.i; // stable tie-break on input order
  });
  return scored.map(({ c, B, finalScore }) => ({
    ...c,
    baseLevel: B,
    finalScore,
  }));
}

/**
 * WRITE-BACK: increment accessCount + stamp lastAccessedAt on the retrieved chunks.
 * Workspace-scoped (the typed update carries `workspaceId`, and the $extends
 * backstop also scopes it). Best-effort: a failure is swallowed (logged via the
 * optional onError) so a write-back error never fails the read path.
 */
export async function recordChunkAccess(
  client: PrismaClient,
  workspaceId: string,
  chunkIds: readonly string[],
  now: Date = new Date(),
  onError?: (e: unknown) => void,
): Promise<void> {
  if (chunkIds.length === 0) return;
  try {
    await client.chunk.updateMany({
      where: { workspaceId, id: { in: [...chunkIds] } },
      data: { accessCount: { increment: 1 }, lastAccessedAt: now },
    });
  } catch (e) {
    onError?.(e);
  }
}

/**
 * Load the ACT-R metadata (accessCount, lastAccessedAt) for a set of chunks,
 * workspace-scoped, so the caller can build ActrCandidates. Returned as a map by
 * chunkId. Uses the typed client (the $extends tenancy backstop applies). Bound as
 * a parameter, never concatenated.
 */
export async function loadActrMeta(
  client: PrismaClient,
  workspaceId: string,
  chunkIds: readonly string[],
): Promise<Map<string, { accessCount: number; lastAccessedAt: Date | null }>> {
  const out = new Map<string, { accessCount: number; lastAccessedAt: Date | null }>();
  if (chunkIds.length === 0) return out;
  const rows = await client.chunk.findMany({
    where: { workspaceId, id: { in: [...chunkIds] } },
    select: { id: true, accessCount: true, lastAccessedAt: true },
  });
  for (const r of rows) {
    out.set(r.id, { accessCount: r.accessCount, lastAccessedAt: r.lastAccessedAt });
  }
  return out;
}

// NOTE(S3): a batched per-chunk timestamped access LOG (the exact ACT-R base-level
// sum over every access instant, vs. the optimized approximation used here) and a
// single round-trip CASE write-back are deferred upgrades beyond S3 scope.
