// Integration: hybridSearch is workspace-scoped across the DENSE (raw $queryRaw
// vector), LEXICAL (FTS), AND fused sets (TASK-7 / T1a).
//
// The load-bearing raw-vector-path tenancy proof: the @connectai/database $extends
// backstop does NOT intercept $queryRaw, so the dense leg hand-scopes
// workspaceId in the SQL. This test seeds a CROSS-TENANT NEAR-MATCH chunk (same
// theme vector + overlapping keywords) in ws-globex and asserts a hybridSearch
// bound to ws-acme returns ZERO globex rows in the dense set, the lexical set,
// AND the fused set, and vice versa. The near-match is NON-VACUOUS: it exists and
// WOULD match if the workspace filter were absent (an extra cross-check runs the
// same query UNSCOPED and confirms it would have returned the foreign row).
//
// Hermetic: a deterministic theme-keyed query embedder (no Ollama). Throwaway
// pgvector container with migrations + manual-indexes applied.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  hybridSearch,
  lexicalOnlySearch,
  type QueryEmbedder,
} from "../../src/application/services/retrieval/hybrid-search.js";
import { seedBrain, embedQueryForSeed, type SeededBrain } from "../fixtures/brain-seed.js";

const CONTAINER_NAME = `connectai-m2hybrid-pg-${randomUUID().slice(0, 8)}`;
// Randomized high port (see router test note) to avoid a fixed-port collision
// with a lingering --rm container in the shared singleFork process.
const PG_PORT = 59000 + Math.floor(Math.random() * 900);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let seeded: SeededBrain;

// Deterministic theme-keyed embedder: maps the query to its theme vector so the
// dense leg behaves predictably without a live embedding provider.
const seedEmbedder: QueryEmbedder = async (_workspaceId, query) =>
  embedQueryForSeed(query);

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  seeded = await seedBrain(prisma);
}, 180_000);

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("hybridSearch tenancy (raw-vector path, T1a)", () => {
  it("bound to ws-acme: zero ws-globex rows in dense, lexical, AND fused sets", async () => {
    const query = "logistics frustration"; // shares NO keyword with the acme chunk
    const acmeWs = seeded.acme.workspaceId;

    const fused = await runWithWorkspace(acmeWs, () =>
      hybridSearch(acmeWs, { query, topK: 25 }, prisma, seedEmbedder),
    );
    const lexical = await runWithWorkspace(acmeWs, () =>
      lexicalOnlySearch(acmeWs, { query: "shipping delays", topK: 25 }, prisma),
    );

    // Every returned chunk belongs to ws-acme (none from globex).
    const fusedChunkIds = fused.map((p) => p.chunkId);
    expect(fusedChunkIds).not.toContain(seeded.globex.shippingChunkId);
    const ownChunks = await prisma.chunk.findMany({
      where: { id: { in: fusedChunkIds } },
      select: { workspaceId: true },
    });
    expect(ownChunks.every((c) => c.workspaceId === acmeWs)).toBe(true);

    const lexChunks = lexical.map((p) => p.chunkId);
    expect(lexChunks).not.toContain(seeded.globex.shippingChunkId);

    // The acme chunk IS found by the dense/fused path (proves embeddings/HNSW).
    expect(fusedChunkIds).toContain(seeded.acme.shippingChunkId);
  });

  it("bound to ws-globex: zero ws-acme rows", async () => {
    const query = "logistics frustration";
    const globexWs = seeded.globex.workspaceId;
    const fused = await runWithWorkspace(globexWs, () =>
      hybridSearch(globexWs, { query, topK: 25 }, prisma, seedEmbedder),
    );
    const fusedChunkIds = fused.map((p) => p.chunkId);
    expect(fusedChunkIds).not.toContain(seeded.acme.shippingChunkId);
    expect(fusedChunkIds).toContain(seeded.globex.shippingChunkId);
  });

  it("the cross-tenant near-match is NON-VACUOUS (an unscoped dense query WOULD return it)", async () => {
    // Run the dense leg WITHOUT the workspace predicate to prove the globex row
    // exists and would match the acme-bound query if the filter were absent.
    const vectorLiteral = `[${embedQueryForSeed("logistics frustration").join(",")}]`;
    const unscoped = await prisma.$queryRawUnsafe<Array<{ chunkId: string; workspaceId: string }>>(
      `SELECT "Chunk"."id" AS "chunkId", "Embedding"."workspaceId" AS "workspaceId"
       FROM "Embedding"
       JOIN "Chunk" ON "Chunk"."id" = "Embedding"."chunkId"
       ORDER BY "Embedding"."vector" <=> '${vectorLiteral}'::vector
       LIMIT 5`,
    );
    const workspaces = new Set(unscoped.map((r) => r.workspaceId));
    // Both tenants' shipping chunks are near the query, so an unscoped query
    // returns rows from BOTH workspaces -> the scoped zero-leak assertion above
    // is meaningful, not vacuous.
    expect(workspaces.has(seeded.acme.workspaceId)).toBe(true);
    expect(workspaces.has(seeded.globex.workspaceId)).toBe(true);
  });

  it("the lexical leg alone returns EMPTY for a no-shared-keyword query (semantic-beats-keyword)", async () => {
    const acmeWs = seeded.acme.workspaceId;
    // "logistics frustration" shares no token with "unhappy with ... shipping
    // delays", so the FTS leg returns nothing while the dense leg finds it.
    const lexical = await runWithWorkspace(acmeWs, () =>
      lexicalOnlySearch(acmeWs, { query: "logistics frustration", topK: 25 }, prisma),
    );
    expect(lexical).toHaveLength(0);

    const fused = await runWithWorkspace(acmeWs, () =>
      hybridSearch(acmeWs, { query: "logistics frustration", topK: 25 }, prisma, seedEmbedder),
    );
    expect(fused.map((p) => p.chunkId)).toContain(seeded.acme.shippingChunkId);
  });
});
