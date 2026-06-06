// Spreading activation over the activity graph (S3, prism recall layer).
// SECURITY-CRITICAL: every hop is workspace-scoped.
//
// After the hybrid legs fuse a set of raw candidates, some genuinely-relevant raw
// chunks rank just below the cutoff because they share little surface text with
// the query. Spreading activation pulls those in by ASSOCIATION: from the seed
// candidates' episodes, it activates linked episodes over the activity graph and
// returns their raw chunks. This is the ACT-R "spread" that lets a memory cue an
// associated memory.
//
// The graph has two bridges (database.md section 2):
//   1. PERSON <-> EPISODE bipartite (`EpisodeParticipant`): two episodes that
//      share a participant (same `personKey`) are linked. (#95's activity graph.)
//   2. ENTITY bridge: a participant's resolved `participantEntityId`
//      (-> `DerivedEntity`) is linked to other entities by `EntityEdge`, whose
//      `weight` is conductance. An edge connects the participants (and thus the
//      episodes) of the two entities.
//
// Activation spreads from the seeds outward, hop by hop, up to HOP_LIMIT hops:
//   - FAN DAMPENING: a node that fans out to `fan` neighbors divides its activation
//     by `1 / ln(fan + e)`, so a hub (many neighbors) does not flood the graph.
//   - EDGE WEIGHT as conductance: an entity-bridge hop multiplies activation by the
//     edge `weight` (a weak link transmits less).
//   - LATERAL INHIBITION: at each hop only the TOP-INHIBITION_KEEP most-activated
//     newly-reached episodes survive (winner-take-most), bounding fan-out (DoS).
//
// *** TENANCY (load-bearing, security-critical). The whole expansion is a single
// recursive CTE run through `$queryRaw` tagged templates. The @connectai/database
// `$extends` backstop does NOT cover `$queryRaw`, so EVERY hop / every recursive
// term / every joined table carries an explicit `"workspaceId" = ${workspaceId}`
// predicate, with the workspaceId bound as a PARAMETER (never string-concatenated).
// The cross-tenant integration test is the non-vacuous proof that an edge sharing
// an entity-like key across two workspaces NEVER walks out of the bound tenant.
// If ANY hop's workspace predicate is dropped, that test must go red. ***

import { Prisma, type PrismaClient } from "@connectai/database";

// ---------------------------------------------------------------------------
// Tunables (named + documented; tuned on a recall sweep, not guessed-final).
// ---------------------------------------------------------------------------

/** How many hops out from the seed episodes the activation spreads. Default 2. */
export const HOP_LIMIT = 2;
/** Lateral inhibition: keep only this many top-activated episodes per hop. */
export const INHIBITION_KEEP = 7;
/**
 * ENFORCED per-frontier-row materialization cap (DoS bound). Applied as a
 * `LIMIT FAN_OUT_CAP` on the UNORDERED candidate union (both bridges) for each
 * frontier row, BEFORE the lateral-inhibition `ORDER BY ... LIMIT INHIBITION_KEEP`.
 * It hard-caps how many neighbor rows a single frontier episode can MATERIALIZE
 * before the inhibition sort, so a pathological hub (fat personKey / hub entity)
 * cannot blow up the recursive working set. With it, total recursive work is bounded
 * by seeds * FAN_OUT_CAP materialized candidates per frontier row over HOP_LIMIT hops.
 */
export const FAN_OUT_CAP = 50;
/** The seed activation each seed episode starts with. */
export const SEED_ACTIVATION = 1;
/**
 * Activation floor: a reached episode below this stops spreading further (its
 * contribution is negligible and not worth another hop's fan-out).
 */
export const ACTIVATION_FLOOR = 0.01;

export interface SpreadInput {
  /** The seed episode ids (the fused candidates' episodes). */
  readonly seedEpisodeIds: readonly string[];
  /** Exclude these chunk ids from the result (the already-retrieved set). */
  readonly excludeChunkIds?: readonly string[];
  /** Max linked raw chunks to return. */
  readonly limit?: number;
}

/** A raw chunk pulled in by association, with its spread activation + provenance. */
export interface SpreadChunk {
  readonly chunkId: string;
  readonly episodeId: string;
  readonly rawText: string;
  readonly breadcrumb: unknown;
  readonly provider: string;
  readonly occurredAt: Date;
  /** The accumulated spreading activation that reached this chunk's episode. */
  readonly activation: number;
}

type SpreadRow = SpreadChunk;

/**
 * The recursive reachability CTE BODY, as a single source of truth shared by the
 * production query and the cross-tenant proof seam (so the two cannot drift). It
 * defines `reachable(episodeId, activation, hop)`. EVERY hop / every joined table
 * carries `"workspaceId" = ${workspaceId}` bound as a parameter (security-critical).
 * Returns the `WITH RECURSIVE reachable AS (...)` fragment WITHOUT a trailing
 * comma, so the caller can append `, otherCte AS (...)` or the final SELECT.
 */
function buildReachableCte(workspaceId: string, seeds: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    WITH RECURSIVE reachable AS (
      -- BASE: seed episodes at full activation, hop 0. Workspace-scoped.
      SELECT
        e."id"          AS "episodeId",
        CAST(${SEED_ACTIVATION} AS double precision) AS "activation",
        0               AS "hop"
      FROM "Episode" e
      WHERE e."workspaceId" = ${workspaceId}
        AND e."id" IN (${Prisma.join(seeds)})

      UNION ALL

      -- RECURSIVE: from each frontier episode, reach neighbor episodes via the two
      -- bridges, then keep only the top INHIBITION_KEEP by attenuated activation.
      -- NOTE(S3): fan in the dampening below is the SOURCE episode's participant
      -- COUNT, an intentional PROXY for the true reachable fan-out (bounded, monotone
      -- in connectivity, and always >= 1 so 1/ln(fan+e) never divides by zero). An
      -- exact reachable-neighbor count is a deferred refinement; the proxy is the S3
      -- choice (cheap, hub-dampening, no div-by-zero).
      SELECT
        nbr."episodeId",
        nbr."activation",
        r."hop" + 1 AS "hop"
      FROM reachable r
      JOIN LATERAL (
        SELECT
          cand."episodeId" AS "episodeId",
          cand."activation" AS "activation"
        FROM (
          -- BRIDGE 1: shared participant (same personKey) -> other episodes.
          SELECT
            pe2."episodeId" AS "episodeId",
            r."activation"
              / ln(
                  (SELECT count(*) FROM "EpisodeParticipant" pf
                    WHERE pf."workspaceId" = ${workspaceId}
                      AND pf."episodeId" = r."episodeId")
                  + exp(1)
                )
              AS "activation"
          FROM "EpisodeParticipant" pe1
          JOIN "EpisodeParticipant" pe2
            ON pe2."workspaceId" = ${workspaceId}
           AND pe2."personKey" = pe1."personKey"
           AND pe2."episodeId" <> r."episodeId"
          WHERE pe1."workspaceId" = ${workspaceId}
            AND pe1."episodeId" = r."episodeId"

          UNION ALL

          -- BRIDGE 2: participant entity -> EntityEdge (weighted) -> entity ->
          -- that entity's participants -> their episodes.
          SELECT
            pe4."episodeId" AS "episodeId",
            r."activation"
              * edge."weight"
              / ln(
                  (SELECT count(*) FROM "EpisodeParticipant" pf
                    WHERE pf."workspaceId" = ${workspaceId}
                      AND pf."episodeId" = r."episodeId")
                  + exp(1)
                )
              AS "activation"
          FROM "EpisodeParticipant" pe3
          JOIN "DerivedEntity" de1
            ON de1."workspaceId" = ${workspaceId}
           AND de1."id" = pe3."participantEntityId"
          JOIN "EntityEdge" edge
            ON edge."workspaceId" = ${workspaceId}
           AND (edge."fromEntityId" = de1."id" OR edge."toEntityId" = de1."id")
          JOIN "DerivedEntity" de2
            ON de2."workspaceId" = ${workspaceId}
           AND de2."id" = CASE WHEN edge."fromEntityId" = de1."id"
                               THEN edge."toEntityId" ELSE edge."fromEntityId" END
          JOIN "EpisodeParticipant" pe4
            ON pe4."workspaceId" = ${workspaceId}
           AND pe4."participantEntityId" = de2."id"
           AND pe4."episodeId" <> r."episodeId"
          WHERE pe3."workspaceId" = ${workspaceId}
            AND pe3."episodeId" = r."episodeId"
            AND pe3."participantEntityId" IS NOT NULL
          -- FAN_OUT_CAP: cap the candidate rows MATERIALIZED per frontier row to the
          -- top FAN_OUT_CAP BY ACTIVATION, before the inhibition sort. Without a cap a
          -- hub entity / fat personKey materializes its entire neighbor frontier (the
          -- UNION ALL of both bridges) and only THEN the outer inhibition trims it, so
          -- the pre-sort working set is unbounded (a DoS surface). The ORDER BY here is
          -- load-bearing: it makes the cap drop only the WEAKEST neighbors, so a hub's
          -- highest-activation (high edge-weight bridge-2) neighbors are NOT lost to an
          -- arbitrary truncation, and the outer inhibition (ORDER BY activation DESC
          -- LIMIT INHIBITION_KEEP) always selects from the true top-activation set.
          -- Total recursive work stays bounded by seeds * FAN_OUT_CAP candidates
          -- materialized per frontier row, over at most HOP_LIMIT hops.
          ORDER BY "activation" DESC
          LIMIT ${FAN_OUT_CAP}
        ) cand
        WHERE cand."activation" >= ${ACTIVATION_FLOOR}
        ORDER BY cand."activation" DESC
        LIMIT ${INHIBITION_KEEP}
      ) nbr ON true
      WHERE r."hop" + 1 <= ${HOP_LIMIT}
    )`;
}

/**
 * Run spreading activation from the seed episodes and return the linked raw chunks
 * (those NOT already in the seed/excluded set), ordered by activation.
 *
 * The recursive CTE `reachable(episodeId, activation, hop)`:
 *   - BASE: the seed episodes at SEED_ACTIVATION, hop 0.
 *   - RECURSE (hop+1 <= HOP_LIMIT): from a frontier episode, reach a neighbor
 *     episode via EITHER bridge, attenuating activation by fan dampening and (for
 *     the entity bridge) edge weight. EVERY table in EVERY term is workspace-scoped.
 * Then the outer query joins reachable episodes to their raw chunks (raw substrate),
 * excludes the seed/excluded chunks, and orders by activation.
 *
 * Fan dampening `1/ln(fan+e)` and edge `weight` are applied inside the SQL; lateral
 * inhibition (top-INHIBITION_KEEP per hop) and the fan-out cap bound the frontier.
 */
export async function spreadingActivation(
  client: PrismaClient,
  workspaceId: string,
  input: SpreadInput,
): Promise<SpreadChunk[]> {
  const seeds = input.seedEpisodeIds;
  if (seeds.length === 0) return [];
  const limit = input.limit ?? 25;
  const exclude = input.excludeChunkIds ?? [];

  // The recursive CTE body is built by buildReachableCte (the single source of
  // truth shared with the cross-tenant proof seam). EVERY hop re-asserts
  // "workspaceId" = ${workspaceId} bound as a parameter (security-critical). Here we
  // append the activated-episode collapse + the FINAL raw-chunk projection, which
  // ALSO A-scopes the Chunk/Episode join (defense in depth).
  const cte = buildReachableCte(workspaceId, seeds);
  const rows = await client.$queryRaw<SpreadRow[]>(Prisma.sql`
    ${cte},
    -- Collapse multiple reach-paths to one episode: keep its MAX activation.
    -- DEDUP CORRECTNESS (S3 fix): a seed episode E can be RE-REACHED at hop >= 1
    -- (E -> neighbor N at hop 1, N -> E at hop 2 over the same mutual edge), so
    -- hop >= 1 alone is not enough to exclude the seeds. We also drop any episode
    -- in the seed set, so a seed's OTHER chunks never re-enter as graph supplements
    -- (which would re-introduce the N-fold-per-episode weight that hybrid-search's
    -- per-episode dedup removed). The seed ids are bound as parameters.
    activated AS (
      SELECT "episodeId", max("activation") AS "activation"
      FROM reachable
      WHERE "hop" >= 1            -- exclude the seeds at hop 0
        AND "episodeId" NOT IN (${Prisma.join(seeds)})  -- and any seed re-reached at hop >= 1
      GROUP BY "episodeId"
    )
    SELECT
      c."id"          AS "chunkId",
      c."episodeId"   AS "episodeId",
      c."rawText"     AS "rawText",
      c."breadcrumb"  AS "breadcrumb",
      ep."provider"   AS "provider",
      ep."occurredAt" AS "occurredAt",
      a."activation"  AS "activation"
    FROM activated a
    JOIN "Chunk"   c  ON c."workspaceId" = ${workspaceId} AND c."episodeId" = a."episodeId"
    JOIN "Episode" ep ON ep."workspaceId" = ${workspaceId} AND ep."id" = a."episodeId"
    WHERE c."rawText" IS NOT NULL
      AND c."id" NOT IN (${exclude.length > 0 ? Prisma.join(exclude) : Prisma.sql`''`})
    ORDER BY a."activation" DESC, c."id" ASC
    LIMIT ${limit}
  `);

  return rows.map((r) => ({
    chunkId: r.chunkId,
    episodeId: r.episodeId,
    rawText: r.rawText,
    breadcrumb: r.breadcrumb,
    provider: r.provider,
    occurredAt: r.occurredAt,
    activation: Number(r.activation),
  }));
}

// NOTE(S3): FAN_OUT_CAP is now ENFORCED as a `LIMIT ${FAN_OUT_CAP}` on the
// per-frontier-row candidate union (inside buildReachableCte), BEFORE the
// lateral-inhibition ORDER BY ... LIMIT ${INHIBITION_KEEP}. So the pre-inhibition
// working set materialized per frontier row is hard-capped (the DoS bound the
// constant always documented). INHIBITION_KEEP (<= FAN_OUT_CAP) then trims the
// survivors. A further global LIMIT on the whole recursive working table is a
// deferred hardening beyond S3 scope.
export const __SPREAD_FANOUT_CAP = FAN_OUT_CAP;

/**
 * TEST-ONLY: run JUST the recursive reachability CTE and return the reached
 * episodes WITH THE OWNING WORKSPACE of each (joined to Episode WITHOUT a final
 * workspace predicate). This is the load-bearing cross-tenant proof seam: it makes
 * a single unscoped recursive HOP observable. The production `spreadingActivation`
 * also A-scopes the final Chunk/Episode join (defense in depth), which would mask a
 * single unscoped hop at the chunk level; this helper deliberately omits that final
 * scope so the test asserts the CTE FRONTIER itself never reaches a foreign
 * workspace. If any hop's `"workspaceId" = ${workspaceId}` is dropped, a B episode
 * appears here and the cross-tenant test goes red. NOT part of any production path.
 */
export async function __reachableEpisodesForTest(
  client: PrismaClient,
  workspaceId: string,
  seedEpisodeIds: readonly string[],
): Promise<Array<{ episodeId: string; ownerWorkspaceId: string }>> {
  if (seedEpisodeIds.length === 0) return [];
  const cte = buildReachableCte(workspaceId, seedEpisodeIds);
  const rows = await client.$queryRaw<Array<{ episodeId: string; ownerWorkspaceId: string }>>(Prisma.sql`
    ${cte}
    SELECT DISTINCT
      reachable."episodeId" AS "episodeId",
      ep."workspaceId"      AS "ownerWorkspaceId"
    FROM reachable
    JOIN "Episode" ep ON ep."id" = reachable."episodeId"  -- NO final workspace scope (proof seam)
  `);
  return rows;
}
