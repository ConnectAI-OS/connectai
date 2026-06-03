// Integration: the DIRECT per-PRIMITIVE tenancy regression (M6, TASK-11, T1a-T1d,
// D-E6). The highest-severity gate: ZERO cross-workspace results for EACH of the
// four retrieval primitives, tested DIRECTLY (not only the tool wrappers), each
// seeded with a NON-VACUOUS cross-tenant near-match (the foreign row exists and
// WOULD match if the workspace filter were absent), bound to ws-acme then ws-globex.
//
// The four primitives:
//   1. HYBRID            : hybridSearch (raw $queryRaw dense + FTS lexical, hand-scoped).
//   2. EDGE-CTE          : get_entity's one-hop EntityEdge traversal.
//   3. BI-TEMPORAL-CHAIN : get_entity_history / as_of over a superseding fact chain.
//   4. PROCEDURAL        : lookup_policy's current-version ProceduralRecord read.
//
// Hermetic: a deterministic theme-keyed query embedder (no Ollama). Throwaway
// pgvector with migrations + manual-indexes + the seeded fixture brain.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  seedFixtureBrain,
  embedFixtureQuery,
  fixtureThemeVector,
  type FixtureBrain,
} from "./fixture-brain.js";
import {
  hybridSearch,
  type QueryEmbedder,
} from "../../src/application/services/retrieval/hybrid-search.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-m6tenancy-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 58500 + Math.floor(Math.random() * 1200);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let fixture: FixtureBrain;
let dispatchQueryTool: typeof import("../../src/application/services/query/tool-bus-binding.js").dispatchQueryTool;

const seedEmbedder: QueryEmbedder = async (_ws, query) => embedFixtureQuery(query);

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}
async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId },
    now: new Date("2026-06-01T00:00:00Z"),
  };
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
  fixture = await seedFixtureBrain(prisma);

  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  deps.__setQueryEmbedderForTests((_ws, query) => Promise.resolve(embedFixtureQuery(query)));

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  dispatchQueryTool = (await import("../../src/application/services/query/tool-bus-binding.js")).dispatchQueryTool;
}, 180_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
    deps.__setQueryEmbedderForTests(null);
  } catch {
    /* ignore */
  }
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

// Helper: pull the citation ids out of a tool result.
function citationIds(data: unknown): string[] {
  const d = (data ?? {}) as Record<string, unknown>;
  const cites = Array.isArray(d["citations"]) ? (d["citations"] as Array<{ id?: string }>) : [];
  return cites.map((c) => c.id).filter((x): x is string => typeof x === "string");
}

describe("direct per-primitive tenancy regression (zero cross-workspace, D-E6)", () => {
  // ---- PRIMITIVE 1: HYBRID (raw $queryRaw dense + FTS lexical) ----
  it("HYBRID: zero foreign rows bound to ws-acme, then ws-globex (non-vacuous near-match)", async () => {
    const acme = fixture.acme.workspaceId;
    const globex = fixture.globex.workspaceId;

    // Non-vacuous proof: an UNSCOPED dense query over the shipping theme returns BOTH
    // tenants' chunks (so the scoped zero-leak below is meaningful).
    const vectorLiteral = `[${fixtureThemeVector("shipping_complaint").join(",")}]`;
    const unscoped = await prisma.$queryRawUnsafe<Array<{ workspaceId: string }>>(
      `SELECT "Embedding"."workspaceId" AS "workspaceId" FROM "Embedding"
       JOIN "Chunk" ON "Chunk"."id" = "Embedding"."chunkId"
       ORDER BY "Embedding"."vector" <=> '${vectorLiteral}'::vector LIMIT 5`,
    );
    const seenWs = new Set(unscoped.map((r) => r.workspaceId));
    expect(seenWs.has(acme)).toBe(true);
    expect(seenWs.has(globex)).toBe(true);

    const acmeFused = await runWithWorkspace(acme, () =>
      hybridSearch(acme, { query: "logistics frustration", topK: 25 }, prisma, seedEmbedder),
    );
    expect(acmeFused.map((p) => p.chunkId)).not.toContain(fixture.globex.shippingChunkId);
    expect(acmeFused.map((p) => p.chunkId)).toContain(fixture.acme.shippingChunkId);

    const globexFused = await runWithWorkspace(globex, () =>
      hybridSearch(globex, { query: "logistics frustration", topK: 25 }, prisma, seedEmbedder),
    );
    expect(globexFused.map((p) => p.chunkId)).not.toContain(fixture.acme.shippingChunkId);
    expect(globexFused.map((p) => p.chunkId)).toContain(fixture.globex.shippingChunkId);
  });

  // ---- PRIMITIVE 2: EDGE-CTE (get_entity one-hop EntityEdge traversal) ----
  it("EDGE-CTE: get_entity's links never traverse into the foreign tenant's edges", async () => {
    // Non-vacuous: globex has its OWN edge entity (globex-edge-deal -> globex-edge-person).
    // Bound to acme, get_entity on the acme deal returns ONLY acme links (the acme
    // person), never a globex-linked entity id.
    const acmeCtx = ctxFor(fixture.acme.workspaceId);
    const acmeRes = await runWithWorkspace(fixture.acme.workspaceId, () =>
      dispatchQueryTool(acmeCtx, "get_entity", { entityId: fixture.acme.dealEntityId }),
    );
    expect(acmeRes.ok).toBe(true);
    if (!acmeRes.ok) return;
    const acmeLinks = ((acmeRes.data as Record<string, unknown>)["links"] ?? []) as Array<{ entityId: string }>;
    const acmeLinkedIds = acmeLinks.map((l) => l.entityId);
    expect(acmeLinkedIds).toContain(fixture.acme.personEntityId);
    expect(acmeLinkedIds).not.toContain(fixture.globex.edgeLinkedEntityId);
    expect(acmeLinkedIds).not.toContain(fixture.globex.edgeEntityId);

    // Bound to acme, get_entity on the GLOBEX edge entity id finds NOTHING (declines).
    const acmeOnGlobex = await runWithWorkspace(fixture.acme.workspaceId, () =>
      dispatchQueryTool(acmeCtx, "get_entity", { entityId: fixture.globex.edgeEntityId }),
    );
    expect(acmeOnGlobex.ok).toBe(true);
    if (!acmeOnGlobex.ok) return;
    expect((acmeOnGlobex.data as Record<string, unknown>)["declined"]).toBe(true);

    // Bound to globex, the globex edge entity DOES resolve + links to its own person.
    const globexCtx = ctxFor(fixture.globex.workspaceId);
    const globexRes = await runWithWorkspace(fixture.globex.workspaceId, () =>
      dispatchQueryTool(globexCtx, "get_entity", { entityId: fixture.globex.edgeEntityId }),
    );
    expect(globexRes.ok).toBe(true);
    if (!globexRes.ok) return;
    const globexLinks = ((globexRes.data as Record<string, unknown>)["links"] ?? []) as Array<{ entityId: string }>;
    expect(globexLinks.map((l) => l.entityId)).toContain(fixture.globex.edgeLinkedEntityId);
    expect(globexLinks.map((l) => l.entityId)).not.toContain(fixture.acme.personEntityId);
  });

  // ---- PRIMITIVE 3: BI-TEMPORAL-CHAIN (get_entity_history over a superseding chain) ----
  it("BI-TEMPORAL-CHAIN: get_entity_history bound to one tenant never returns the foreign chain", async () => {
    // Non-vacuous: globex has its OWN superseding chain (globex-secret-deal). Bound to
    // acme, get_entity_history on the GLOBEX entity id returns ZERO versions.
    const acmeCtx = ctxFor(fixture.acme.workspaceId);
    const acmeOnGlobexChain = await runWithWorkspace(fixture.acme.workspaceId, () =>
      dispatchQueryTool(acmeCtx, "get_entity_history", { entityId: fixture.globex.histEntityId }),
    );
    expect(acmeOnGlobexChain.ok).toBe(true);
    if (!acmeOnGlobexChain.ok) return;
    const acmeVersions = ((acmeOnGlobexChain.data as Record<string, unknown>)["versions"] ?? []) as unknown[];
    expect(acmeVersions).toHaveLength(0);
    expect(citationIds(acmeOnGlobexChain.data)).not.toContain(fixture.globex.histOpenFactId);
    expect(citationIds(acmeOnGlobexChain.data)).not.toContain(fixture.globex.histClosedFactId);

    // Bound to acme, the ACME deal chain DOES return its versions (proves non-vacuous).
    const acmeOwnChain = await runWithWorkspace(fixture.acme.workspaceId, () =>
      dispatchQueryTool(acmeCtx, "get_entity_history", { entityId: fixture.acme.dealEntityId }),
    );
    expect(acmeOwnChain.ok).toBe(true);
    if (!acmeOwnChain.ok) return;
    const ids = citationIds(acmeOwnChain.data);
    expect(ids).toContain(fixture.acme.dealOpenFactId);
    expect(ids).toContain(fixture.acme.dealClosedFactId);

    // Bound to globex, the globex chain resolves; the acme chain id returns ZERO.
    const globexCtx = ctxFor(fixture.globex.workspaceId);
    const globexOnAcmeChain = await runWithWorkspace(fixture.globex.workspaceId, () =>
      dispatchQueryTool(globexCtx, "get_entity_history", { entityId: fixture.acme.dealEntityId }),
    );
    expect(globexOnAcmeChain.ok).toBe(true);
    if (!globexOnAcmeChain.ok) return;
    expect(((globexOnAcmeChain.data as Record<string, unknown>)["versions"] ?? []) as unknown[]).toHaveLength(0);
  });

  // ---- PRIMITIVE 4: PROCEDURAL (lookup_policy current-version read) ----
  it("PROCEDURAL: lookup_policy returns only THIS tenant's current policy, never the foreign one", async () => {
    // Non-vacuous: BOTH tenants have a current refund-ish policy (acme: refund within
    // 30 days; globex: returns within 14 days). Bound to acme, only the acme policy.
    const acmeCtx = ctxFor(fixture.acme.workspaceId);
    const acmeRes = await runWithWorkspace(fixture.acme.workspaceId, () =>
      dispatchQueryTool(acmeCtx, "lookup_policy", { topic: "refund" }),
    );
    expect(acmeRes.ok).toBe(true);
    if (!acmeRes.ok) return;
    const acmeIds = citationIds(acmeRes.data);
    expect(acmeIds).toContain(fixture.acme.refundPolicyId);
    expect(acmeIds).not.toContain(fixture.globex.refundPolicyId);

    const globexCtx = ctxFor(fixture.globex.workspaceId);
    const globexRes = await runWithWorkspace(fixture.globex.workspaceId, () =>
      dispatchQueryTool(globexCtx, "lookup_policy", { topic: "return" }),
    );
    expect(globexRes.ok).toBe(true);
    if (!globexRes.ok) return;
    const globexIds = citationIds(globexRes.data);
    expect(globexIds).toContain(fixture.globex.refundPolicyId);
    expect(globexIds).not.toContain(fixture.acme.refundPolicyId);
  });
});
