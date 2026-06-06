// EntityEdge reinforce / decay / prune (S4 loop adaptation, the graph self-tunes).
// database.md section 2 (ACT-R / graph metadata: per-edge weight, lastReinforcedAt
// for the reinforce/decay/prune link graph).
//
// The S3 spreading-activation reader treats EntityEdge.weight as CONDUCTANCE: a
// bridge-2 hop multiplies the spreading activation by edge.weight (a weak link
// transmits less). S4 closes the learning loop over that same column:
//
//   - reinforce(edgeIds): when a recall TRAVERSES an edge (spreading activation
//     surfaced a linked chunk via that entity-bridge edge), bump its weight toward
//     a cap and stamp lastReinforcedAt = now. The graph strengthens the links it
//     actually uses (Hebbian: edges that fire together wire together). Bounded,
//     idempotent-safe, workspace-scoped. FIRE-AND-FORGET on the read path (see
//     recall.ts; mirrors the S3 accessCount write-back: never block recall p50).
//   - decay(workspaceId): a periodic job that multiplies every edge's weight by a
//     time-based decay factor (older lastReinforcedAt = more decay), so an edge the
//     loop stops using fades. Bounded below by 0.
//   - prune(workspaceId): a periodic job that deletes edges whose weight has fallen
//     below WEIGHT_FLOOR (a faded, unused link is removed so the graph does not grow
//     monotonically). Workspace-scoped.
//
// TENANCY: reinforce/decay use the TYPED Prisma client (the @connectai/database
// $extends tenancy backstop applies to updateMany/deleteMany), and ALSO carry an
// explicit `workspaceId` in every where-clause (defense in depth). The one raw-SQL
// path (decay's single-statement time-based multiply) HAND-SCOPES workspaceId as a
// bound parameter, because $extends does NOT cover $queryRaw / $executeRaw.

import { Prisma, type PrismaClient } from "@connectai/database";

// ---------------------------------------------------------------------------
// Tunables (named + documented + configurable; tuned later on a recall sweep, not
// guessed-final). Mirrors the actr-rerank.ts / spreading-activation.ts convention.
// ---------------------------------------------------------------------------

/** How much a single reinforce adds to an edge's weight (before the cap). */
export const REINFORCE_DELTA = 0.2;
/**
 * Upper bound on edge weight. Reinforce saturates here so a hot edge cannot grow
 * unbounded and dominate spreading activation (the conductance stays in a sane band).
 */
export const WEIGHT_CAP = 5;
/**
 * Per-decay-unit retention factor in (0,1): the weight kept after ONE decay time
 * unit elapses since lastReinforcedAt. 0.95 means an edge loses ~5% of its weight
 * per unit of inactivity. Applied as weight * DECAY_PER_UNIT^(age in units), so a
 * fresh edge (age ~0) barely moves and a stale edge fades geometrically.
 */
export const DECAY_PER_UNIT = 0.95;
/** The decay time UNIT in milliseconds. One day is a reasonable business cadence. */
export const DECAY_UNIT_MS = 24 * 60 * 60 * 1000;
/**
 * Prune floor: an edge whose weight falls below this is deleted by prune(). Set
 * below the default seed weight (1) and below one REINFORCE_DELTA so a never-yet-
 * reinforced default edge is NOT pruned on day one; only a decayed-away edge is.
 */
export const WEIGHT_FLOOR = 0.1;

// ---------------------------------------------------------------------------
// reinforce
// ---------------------------------------------------------------------------

/**
 * Reinforce the given edges: bump weight by REINFORCE_DELTA, bounded at WEIGHT_CAP,
 * and stamp lastReinforcedAt = now. Workspace-scoped (the typed updateMany carries
 * workspaceId AND the $extends backstop scopes it). Idempotent-SAFE: calling it
 * twice keeps climbing toward the cap and never exceeds it (the cap is enforced by
 * a least() in the single-statement raw update). Best-effort by default: the caller
 * on the read path fires this fire-and-forget (see recall.ts), so a failure here
 * must never affect the read. Returns the number of edges updated.
 *
 * The bounded bump is a SINGLE atomic statement (`weight = least(weight + delta,
 * cap)`), so concurrent reinforces compose correctly (no read-modify-write race).
 * It is raw SQL, so workspaceId is HAND-SCOPED as a bound parameter ($extends does
 * not cover $executeRaw).
 */
export async function reinforceEdges(
  client: PrismaClient,
  workspaceId: string,
  edgeIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  if (edgeIds.length === 0) return 0;
  // SECURITY-CRITICAL: workspaceId is bound as a parameter, never concatenated, and
  // asserted on EVERY row updated (the $extends backstop does not cover $executeRaw).
  const updated = await client.$executeRaw(Prisma.sql`
    UPDATE "EntityEdge"
       SET "weight" = least("weight" + ${REINFORCE_DELTA}, ${WEIGHT_CAP}::double precision),
           "lastReinforcedAt" = ${now}
     WHERE "workspaceId" = ${workspaceId}
       AND "id" IN (${Prisma.join([...edgeIds])})
  `);
  return updated;
}

// ---------------------------------------------------------------------------
// traversed-edge discovery (the reinforce hook input)
// ---------------------------------------------------------------------------

/**
 * Given the recall's seed episodes and the episodes that spreading activation
 * surfaced as linked supplements, return the EntityEdge ids that BRIDGE them: an
 * edge whose two entities have participants in (a seed episode) and (a linked
 * episode) respectively. These are the entity-bridge (bridge-2) edges the recall
 * actually traversed, so reinforcing exactly these strengthens the links the loop
 * used. Workspace-scoped (raw SQL, every table hand-scoped to workspaceId as a
 * bound parameter; the @connectai/database $extends backstop does NOT cover
 * $queryRaw). Returns a de-duplicated list of edge ids.
 *
 * NOTE(S4): this mirrors the bridge-2 join in spreading-activation.ts
 * (DerivedEntity <- EpisodeParticipant on each side, EntityEdge between the two
 * entities), restricted to the (seed-episode, linked-episode) endpoints, so the
 * set of edges returned is exactly those a recall traversed. It does NOT cover the
 * participant-only bridge-1 (shared personKey) hops: those have no EntityEdge to
 * reinforce (bridge 1 is a participant co-occurrence, not an entity edge).
 */
export async function traversedEdgeIds(
  client: PrismaClient,
  workspaceId: string,
  seedEpisodeIds: readonly string[],
  linkedEpisodeIds: readonly string[],
): Promise<string[]> {
  if (seedEpisodeIds.length === 0 || linkedEpisodeIds.length === 0) return [];
  const rows = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT DISTINCT edge."id" AS "id"
    FROM "EntityEdge" edge
    JOIN "DerivedEntity" deFrom
      ON deFrom."workspaceId" = ${workspaceId}
     AND deFrom."id" = edge."fromEntityId"
    JOIN "DerivedEntity" deTo
      ON deTo."workspaceId" = ${workspaceId}
     AND deTo."id" = edge."toEntityId"
    JOIN "EpisodeParticipant" peA
      ON peA."workspaceId" = ${workspaceId}
     AND peA."participantEntityId" IN (deFrom."id", deTo."id")
    JOIN "EpisodeParticipant" peB
      ON peB."workspaceId" = ${workspaceId}
     AND peB."participantEntityId" IN (deFrom."id", deTo."id")
     AND peB."participantEntityId" <> peA."participantEntityId"
    WHERE edge."workspaceId" = ${workspaceId}
      AND peA."episodeId" IN (${Prisma.join([...seedEpisodeIds])})
      AND peB."episodeId" IN (${Prisma.join([...linkedEpisodeIds])})
  `);
  return Array.from(new Set(rows.map((r) => r.id)));
}

// ---------------------------------------------------------------------------
// decay (periodic job)
// ---------------------------------------------------------------------------

/**
 * Decay every edge's weight for a workspace by a time-based factor: an edge that
 * has not been reinforced for `age` decay-units is multiplied by
 * DECAY_PER_UNIT^age, so a fresh edge (age ~0 -> factor ~1) barely moves and a
 * stale edge fades geometrically. An edge that was NEVER reinforced
 * (lastReinforcedAt IS NULL) decays from createdAt (its age basis), so a created-
 * but-never-used edge also fades over time. Bounded: the multiply only shrinks
 * weight (factor in (0,1]) and never below 0.
 *
 * Single SQL statement (the per-row age differs, so a typed updateMany cannot
 * express it). SECURITY-CRITICAL: workspaceId is HAND-SCOPED as a bound parameter
 * (raw SQL; $extends does not cover $executeRaw). `now` injected for determinism.
 * Returns the number of edges updated.
 */
export async function decayEdges(
  client: PrismaClient,
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  return client.$executeRaw(Prisma.sql`
    UPDATE "EntityEdge"
       SET "weight" = "weight"
         * power(
             ${DECAY_PER_UNIT}::double precision,
             greatest(
               extract(epoch FROM (${now} - coalesce("lastReinforcedAt", "createdAt")))
                 / (${DECAY_UNIT_MS}::double precision / 1000),
               0
             )
           )
     WHERE "workspaceId" = ${workspaceId}
  `);
}

// ---------------------------------------------------------------------------
// prune (periodic job)
// ---------------------------------------------------------------------------

/**
 * Delete every edge for a workspace whose weight has fallen below WEIGHT_FLOOR (a
 * faded, unused link). Workspace-scoped via the typed deleteMany (workspaceId in
 * the where AND the $extends backstop). Returns the number of edges deleted.
 *
 * NOTE(S4): prune runs AFTER decay in a maintenance pass (decay first lowers
 * weights, then prune removes the sub-floor ones). A just-created default edge
 * (weight 1) is well above the floor, so prune never removes a brand-new edge; only
 * one that decay has aged below the floor.
 */
export async function pruneEdges(
  client: PrismaClient,
  workspaceId: string,
): Promise<number> {
  const { count } = await client.entityEdge.deleteMany({
    where: { workspaceId, weight: { lt: WEIGHT_FLOOR } },
  });
  return count;
}
