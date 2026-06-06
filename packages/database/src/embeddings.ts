// Raw-SQL embedding helpers (M1). The pgvector `Embedding.vector` column is
// Unsupported() in the Prisma schema, so it is NOT a typed client field: it can
// only be written / read via $executeRaw / $queryRaw. This module is the single
// home for those raw statements.
//
// TENANCY (load-bearing, see the $extends caveat in ./index.ts): the
// $extends tenancy backstop does NOT intercept $queryRaw / $executeRaw. So
// EVERY statement here hand-scopes the tenant with an explicit
// `WHERE "workspaceId" = ${workspaceId}` predicate (insert carries the column
// directly). There is no automatic backstop for raw SQL; this hand-scoping IS
// the tenancy enforcement for the embedding paths.
//
// PRIVACY (.claude/rules/database.md, GOVERNED-RAW). Under governed-raw the
// vector MAY be computed over RAW chunk text (Chunk.rawText), not only derived
// text: the `embeddingSource` discriminator records which ("raw" vs "derived").
// The plaintext ANN vector is the documented embedding-inversion surface (a lossy
// raw-reconstruction surface; database.md section 7), mitigated by the
// key-separated encrypted zone + RLS + access audit. This module persists / reads
// the vector + the model id + the source discriminator; `model` and
// `embeddingSource` are non-sensitive metadata. Tenancy / binding behavior is
// unchanged: every statement here still hand-scopes `WHERE "workspaceId" = ...`
// (the $extends backstop does not cover raw SQL).

import { prisma as defaultPrisma } from "./index.js";
import type { PrismaClient } from "./generated/prisma/index.js";

/** The pinned embedding dimension. MUST equal COBRAIN_EMBEDDING_DIM in @connectai/inference. */
export const EMBEDDING_DIM = 1024;

/**
 * Serialize a JS number[] into the pgvector text literal `'[v1,v2,...]'`. The
 * value is passed as a bound parameter and cast `::vector` in SQL (never string
 * concatenated into the statement), so this is injection-safe. Rejects a vector
 * whose width does not match the pinned dim, so a mis-dimensioned vector fails
 * loudly here rather than at the database.
 */
function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length !== EMBEDDING_DIM) {
    throw new Error(
      `insertEmbedding: vector has ${vector.length} dims but the pinned dim is ${EMBEDDING_DIM}`,
    );
  }
  for (const v of vector) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error("insertEmbedding: vector contains a non-finite value");
    }
  }
  return `[${vector.join(",")}]`;
}

export interface InsertEmbeddingArgs {
  readonly workspaceId: string;
  readonly chunkId: string;
  readonly vector: readonly number[];
  readonly model: string;
  /**
   * GOVERNED-RAW (database.md section 2). The substrate the vector was computed over: "raw" (over
   * Chunk.rawText, the durable-raw recall substrate) or "derived" (over Chunk.derivedText). Defaults
   * to "derived" so existing callers / the legacy path are unchanged; the raw ingest path passes
   * "raw". S3 retrieval filters on this to run recall over the raw substrate.
   */
  readonly embeddingSource?: "raw" | "derived";
  /** Optional explicit id; defaults to a generated cuid-like id. */
  readonly id?: string;
}

/**
 * Insert (or replace) the embedding for a chunk. Parameterized `$executeRaw`
 * with a `::vector` cast. The chunkId is UNIQUE on Embedding, so a re-ingest
 * upserts (ON CONFLICT) rather than duplicating. The workspaceId is written on
 * the row directly (the tenant scope for this write).
 */
export async function insertEmbedding(
  args: InsertEmbeddingArgs,
  client: PrismaClient = defaultPrisma,
): Promise<void> {
  const literal = toVectorLiteral(args.vector);
  const id = args.id ?? cuidish();
  // GOVERNED-RAW: the substrate discriminator. Defaults to "derived" so the legacy path is unchanged.
  const embeddingSource = args.embeddingSource ?? "derived";
  // ON CONFLICT (chunkId) so a re-ingest of the same chunk replaces the vector
  // rather than failing the unique constraint. The workspaceId is part of the
  // written row; the conflict target is the chunk's unique key. The UPDATE branch
  // is WHERE-scoped to the workspace, so a conflict on a chunkId owned by a
  // DIFFERENT workspace updates 0 rows (and inserts 0, the conflict suppressed it).
  const affected = await client.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${id}, ${args.workspaceId}, ${args.chunkId}, ${literal}::vector, ${args.model}, ${embeddingSource}, now())
    ON CONFLICT ("chunkId") DO UPDATE
      SET "vector" = EXCLUDED."vector",
          "model" = EXCLUDED."model",
          "embeddingSource" = EXCLUDED."embeddingSource"
    WHERE "Embedding"."workspaceId" = ${args.workspaceId}
  `;
  // Loud failure (FIX-7): a 0-row upsert means the conflicting chunk's embedding
  // belongs to another workspace (the WHERE-scoped UPDATE matched nothing and the
  // INSERT was suppressed by the conflict). Silently no-op'ing would drop a vector
  // and corrupt dense retrieval, so fail closed with a precise message.
  if (affected === 0) {
    throw new Error(
      `insertEmbedding: upsert affected 0 rows for chunkId=${args.chunkId} in ` +
        `workspaceId=${args.workspaceId}. The chunk's existing embedding is owned by a ` +
        `different workspace (the workspace-scoped ON CONFLICT UPDATE matched no row).`,
    );
  }
}

export interface SemanticNeighbor {
  readonly chunkId: string;
  readonly embeddingId: string;
  /** Cosine distance (0 = identical direction). Lower is nearer. */
  readonly distance: number;
}

/**
 * k-nearest-neighbor cosine search over the workspace's embeddings, using the
 * HNSW index (the `<=>` cosine-distance operator). HAND-SCOPED:
 * `WHERE "workspaceId" = ${workspaceId}` guarantees no foreign tenant's vector
 * is ever returned (the $extends backstop does not cover this raw query).
 */
export async function semanticNeighbors(
  args: {
    workspaceId: string;
    query: readonly number[];
    limit?: number;
  },
  client: PrismaClient = defaultPrisma,
): Promise<SemanticNeighbor[]> {
  const literal = toVectorLiteral(args.query);
  const limit = Math.max(1, Math.min(args.limit ?? 10, 200));
  const rows = await client.$queryRaw<
    Array<{ chunkId: string; embeddingId: string; distance: number }>
  >`
    SELECT "chunkId", "id" AS "embeddingId", ("vector" <=> ${literal}::vector) AS "distance"
    FROM "Embedding"
    WHERE "workspaceId" = ${args.workspaceId}
    ORDER BY "vector" <=> ${literal}::vector
    LIMIT ${limit}
  `;
  return rows.map((r) => ({
    chunkId: r.chunkId,
    embeddingId: r.embeddingId,
    distance: Number(r.distance),
  }));
}

/**
 * Read back an embedding vector for a chunk (mainly for tests / verification).
 * HAND-SCOPED to the workspace. Returns the vector parsed back to number[], or
 * null if the chunk has no embedding in this workspace.
 */
export async function getEmbeddingByChunk(
  args: { workspaceId: string; chunkId: string },
  client: PrismaClient = defaultPrisma,
): Promise<{ embeddingId: string; model: string; vector: number[] } | null> {
  const rows = await client.$queryRaw<
    Array<{ embeddingId: string; model: string; vectorText: string }>
  >`
    SELECT "id" AS "embeddingId", "model", "vector"::text AS "vectorText"
    FROM "Embedding"
    WHERE "workspaceId" = ${args.workspaceId} AND "chunkId" = ${args.chunkId}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    embeddingId: row.embeddingId,
    model: row.model,
    vector: parseVectorText(row.vectorText),
  };
}

/** Parse a pgvector text representation `[v1,v2,...]` back into a number[]. */
function parseVectorText(text: string): number[] {
  const inner = text.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (inner.length === 0) return [];
  return inner.split(",").map((s) => Number(s));
}

/**
 * A small, collision-resistant id generator for raw inserts (the Prisma
 * @default(cuid()) only fires through the typed client). Not a real cuid; a
 * timestamp + random suffix is sufficient for a row id and avoids a dependency.
 */
function cuidish(): string {
  return (
    "emb_" +
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 12)
  );
}
