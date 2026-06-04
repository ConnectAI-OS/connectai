// Workspace-scoped HYBRID retrieval primitive (TASK-7, M2).
//
// hybridSearch fuses a DENSE leg (pgvector HNSW cosine over the M1 embedding)
// and a LEXICAL leg (Postgres full-text ts_rank over Chunk.derivedText) with
// Reciprocal Rank Fusion. It is the body behind the `semantic_search` tool and
// (later) the loop's recall path.
//
// TENANCY (load-bearing, SR-2): `workspaceId` is the NON-optional first arg.
// The dense leg is a raw `$queryRaw` query, and the @connectai/database `$extends`
// tenancy backstop does NOT intercept `$queryRaw`/`$executeRaw` (documented in
// packages/database/src/index.ts). So the dense SQL HAND-SCOPES the tenant with
// an explicit `WHERE "Embedding"."workspaceId" = ${workspaceId}` predicate, with
// the workspaceId (and the query vector, and every filter value) bound as a
// PARAMETER via Prisma's tagged-template `$queryRaw` (never string-concatenated
// into the SQL, so there is no injection surface). The lexical leg also carries
// the workspaceId predicate explicitly. The hybrid-tenancy integration test is
// the non-vacuous proof that a cross-tenant near-match never leaks through
// either leg or the fused set.
//
// PRIVACY (.claude/rules/database.md): every returned passage is the DERIVED
// `Chunk.derivedText` plus its `breadcrumb` (provider/externalId/permalink),
// never a raw provider body. The query embedding is computed over the OWNER's
// free-text query string through the @connectai/inference `embed()` chokepoint;
// the tool layer redacts that query to a sentinel before any ledger hash.
//
// DIM: the embedding dimension is read from the resolved D5 value
// (EMBEDDING_DIM, exported by @connectai/database, which equals the inference
// catalog `dimensions` and the schema `vector(1024)`). It is never re-hardcoded
// here. The vector is bound as a `::vector` cast parameter.

import { prisma, Prisma, EMBEDDING_DIM, type PrismaClient } from "@connectai/database";
import { embed } from "@connectai/inference";
import { reciprocalRankFusion } from "./rrf.js";

/**
 * The query-embedding function. Defaults to the real @connectai/inference embed()
 * chokepoint (which carries the budget gate, audit, dim assertion, and routes to
 * the configured provider). Injectable so a hermetic integration test can supply
 * a deterministic theme-keyed vector without standing up the inference
 * singleton's budget read against a throwaway DB. The production path NEVER
 * passes this; it uses embed() (so the no-SDK-import chokepoint rule holds).
 */
export type QueryEmbedder = (
  workspaceId: string,
  query: string,
) => Promise<number[]>;

async function defaultQueryEmbedder(
  workspaceId: string,
  query: string,
): Promise<number[]> {
  const embedded = await embed({ workspaceId, texts: [query] });
  if (!embedded.ok) {
    throw new Error(
      `hybridSearch: query embedding failed (${embedded.error.code}): ${embedded.error.message}`,
    );
  }
  const v = embedded.data.vectors[0];
  if (!v) throw new Error("hybridSearch: embed() returned no vector for the query");
  return v;
}

/** The four ingest source types (matches the `semantic_search` tool schema). */
export type RetrievalSourceType = "GMAIL" | "CALENDAR" | "SLACK" | "GRANOLA" | "HUBSPOT";

export interface HybridSearchArgs {
  /** The owner's natural-language query (already validated non-empty upstream). */
  readonly query: string;
  /** Number of fused passages to return. */
  readonly topK?: number;
  /** Optional provider filter, applied to BOTH legs. */
  readonly sourceTypes?: readonly RetrievalSourceType[];
  /** Optional lower bound on Episode.occurredAt (ISO string), applied to BOTH legs. */
  readonly dateFrom?: string;
  /** Optional upper bound on Episode.occurredAt (ISO string), applied to BOTH legs. */
  readonly dateTo?: string;
}

/** A ranked passage returned by hybrid search. Derived text + breadcrumb only. */
export interface RetrievedPassage {
  /** The Chunk id (the fusion key, surfaced so the router can map citations). */
  readonly chunkId: string;
  /** The DERIVED passage text (never a raw provider body). */
  readonly text: string;
  /** Fused RRF score (higher is more relevant). */
  readonly score: number;
  /** The provider the underlying episode came from (e.g. "GMAIL"). */
  readonly sourceType: string;
  /** When the underlying episode occurred. */
  readonly occurredAt: Date;
  /** The breadcrumb { provider, externalId, permalink } for re-fetch / citation. */
  readonly citation: unknown;
}

// One row from either DB leg (the columns both legs select).
interface LegRow {
  chunkId: string;
  derivedText: string;
  breadcrumb: unknown;
  provider: string;
  occurredAt: Date;
}

interface DenseLegRow extends LegRow {
  distance: number;
}

// How many candidates to pull from each leg before fusing. A small multiple of
// topK gives RRF room to reward candidates that rank in both legs without
// scanning the whole table.
const PER_LEG_CANDIDATES = 50;

// Dense-leg cosine-DISTANCE ceiling (0 = identical direction, 1 = orthogonal,
// 2 = opposite). HNSW returns the k nearest regardless of how far they are, so
// without a ceiling an unrelated query still surfaces its nearest (irrelevant)
// chunk, defeating the router's ground-or-decline. A ceiling of 0.6 keeps
// genuinely-related passages (cosine similarity > ~0.4) and drops orthogonal
// ones, so an off-topic query yields an EMPTY dense leg and the router declines
// honestly. This is a recall/precision floor, NOT a learned rerank (rerank
// stays a flagged follow-on).
const DENSE_DISTANCE_CEILING = 0.6;

/**
 * Build the shared filter predicates that apply identically to BOTH legs:
 * the mandatory workspace scope, plus the optional provider / date-window
 * filters. Returns an array of `Prisma.Sql` fragments AND'd into each leg's
 * WHERE clause. Every value is a bound parameter (no string concatenation).
 */
function sharedPredicates(
  workspaceId: string,
  args: HybridSearchArgs,
): Prisma.Sql[] {
  const preds: Prisma.Sql[] = [
    // LOAD-BEARING tenancy line: the raw query is NOT covered by the $extends
    // backstop, so the workspace scope is enforced here, bound as a parameter.
    Prisma.sql`"Embedding"."workspaceId" = ${workspaceId}`,
  ];

  if (args.sourceTypes && args.sourceTypes.length > 0) {
    preds.push(
      Prisma.sql`"Episode"."provider" IN (${Prisma.join(args.sourceTypes)})`,
    );
  }
  if (args.dateFrom) {
    preds.push(Prisma.sql`"Episode"."occurredAt" >= ${new Date(args.dateFrom)}`);
  }
  if (args.dateTo) {
    preds.push(Prisma.sql`"Episode"."occurredAt" <= ${new Date(args.dateTo)}`);
  }
  return preds;
}

/** Serialize a JS number[] into the pgvector text literal `[v1,v2,...]`. */
function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIM) {
    throw new Error(
      `hybridSearch: query embedding has ${vector.length} dims but the pinned dim is ${EMBEDDING_DIM}`,
    );
  }
  return `[${vector.join(",")}]`;
}

/**
 * Workspace-scoped hybrid search: dense (HNSW cosine) + lexical (FTS ts_rank),
 * fused with RRF. `workspaceId` is NON-optional and is enforced inside BOTH
 * legs (the dense leg hand-scopes it in raw SQL; the lexical leg carries the
 * same predicate). Returns ranked, derived-text-only passages with breadcrumbs.
 *
 * The `client` arg lets integration tests pass a throwaway-bound PrismaClient;
 * it defaults to the process-wide scoped singleton.
 */
export async function hybridSearch(
  workspaceId: string,
  args: HybridSearchArgs,
  client: PrismaClient = prisma,
  embedder: QueryEmbedder = defaultQueryEmbedder,
): Promise<RetrievedPassage[]> {
  const topK = args.topK ?? 8;
  const shared = sharedPredicates(workspaceId, args);
  const whereShared = Prisma.join(shared, " AND ");

  // ---- DENSE leg: embed the query through the chokepoint, then HNSW cosine.
  const queryVector = await embedder(workspaceId, args.query);
  const vectorLiteral = toVectorLiteral(queryVector);

  const denseRowsRaw = await client.$queryRaw<DenseLegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."derivedText" AS "derivedText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt",
      ("Embedding"."vector" <=> ${vectorLiteral}::vector) AS "distance"
    FROM "Embedding"
    JOIN "Chunk"   ON "Chunk"."id" = "Embedding"."chunkId"
    JOIN "Episode" ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
    ORDER BY "Embedding"."vector" <=> ${vectorLiteral}::vector
    LIMIT ${PER_LEG_CANDIDATES}
  `);
  // Apply the relevance floor: drop dense candidates beyond the cosine-distance
  // ceiling so an off-topic query produces an empty dense leg (ground-or-decline).
  const denseRows: LegRow[] = denseRowsRaw.filter(
    (r) => Number(r.distance) <= DENSE_DISTANCE_CEILING,
  );

  // ---- LEXICAL leg: ts_rank over the FTS index, same shared predicates.
  // plainto_tsquery turns the free-text query into a conjunctive tsquery; the
  // `@@` match plus the workspace predicate scopes the leg to the tenant.
  const lexicalRows = await client.$queryRaw<LegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."derivedText" AS "derivedText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt"
    FROM "Chunk"
    JOIN "Embedding" ON "Embedding"."chunkId" = "Chunk"."id"
    JOIN "Episode"   ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
      AND to_tsvector('english', "Chunk"."derivedText") @@ plainto_tsquery('english', ${args.query})
    ORDER BY ts_rank(to_tsvector('english', "Chunk"."derivedText"), plainto_tsquery('english', ${args.query})) DESC
    LIMIT ${PER_LEG_CANDIDATES}
  `);

  // ---- FUSE with RRF (rank-based; no score normalization across the legs).
  const denseRanked = denseRows.map((r) => r.chunkId);
  const lexicalRanked = lexicalRows.map((r) => r.chunkId);
  const fused = reciprocalRankFusion([denseRanked, lexicalRanked], { topK });

  // Build a lookup of the row data (either leg may carry a given chunk).
  const byId = new Map<string, LegRow>();
  for (const r of denseRows) if (!byId.has(r.chunkId)) byId.set(r.chunkId, r);
  for (const r of lexicalRows) if (!byId.has(r.chunkId)) byId.set(r.chunkId, r);

  const passages: RetrievedPassage[] = [];
  for (const cand of fused) {
    const row = byId.get(cand.id);
    if (!row) continue;
    passages.push({
      chunkId: row.chunkId,
      text: row.derivedText,
      score: cand.score,
      sourceType: row.provider,
      occurredAt: row.occurredAt,
      citation: row.breadcrumb,
    });
  }
  return passages;
}

/**
 * The LEXICAL-only leg, exposed for the router's "semantic beats keyword" proof
 * (the acceptance asserts a query whose answer shares NO keyword with a chunk
 * returns EMPTY from the lexical leg alone while the dense leg finds it). Same
 * workspace scope + filters as `hybridSearch`'s lexical leg.
 */
export async function lexicalOnlySearch(
  workspaceId: string,
  args: HybridSearchArgs,
  client: PrismaClient = prisma,
): Promise<RetrievedPassage[]> {
  const topK = args.topK ?? 8;
  const shared = sharedPredicates(workspaceId, args);
  const whereShared = Prisma.join(shared, " AND ");
  const rows = await client.$queryRaw<LegRow[]>(Prisma.sql`
    SELECT
      "Chunk"."id"          AS "chunkId",
      "Chunk"."derivedText" AS "derivedText",
      "Chunk"."breadcrumb"  AS "breadcrumb",
      "Episode"."provider"  AS "provider",
      "Episode"."occurredAt" AS "occurredAt"
    FROM "Chunk"
    JOIN "Embedding" ON "Embedding"."chunkId" = "Chunk"."id"
    JOIN "Episode"   ON "Episode"."id" = "Chunk"."episodeId"
    WHERE ${whereShared}
      AND to_tsvector('english', "Chunk"."derivedText") @@ plainto_tsquery('english', ${args.query})
    ORDER BY ts_rank(to_tsvector('english', "Chunk"."derivedText"), plainto_tsquery('english', ${args.query})) DESC
    LIMIT ${topK}
  `);
  return rows.map((r) => ({
    chunkId: r.chunkId,
    text: r.derivedText,
    score: 0,
    sourceType: r.provider,
    occurredAt: r.occurredAt,
    citation: r.breadcrumb,
  }));
}
