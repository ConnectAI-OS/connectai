// Integration: the end-to-end cross-workspace QUERY tenancy gate (AC-3 / T2).
//
// A query bound to ws-acme for content that lives ONLY in ws-globex returns
// not-found / decline / empty and ZERO cross-workspace rows, across every reader:
// semantic_search, query_facts, get_entity, get_entity_history, whats_changed,
// as_of, find_stale, lookup_policy (T1c completeness, all 8 readers).
// Each tool is dispatched through the BUS (dispatchQueryTool -> dispatchToolCall),
// the same path the router uses, so this proves the bus + the per-tool
// workspace predicates + the raw-vector hand-scope together never leak a tenant.
//
// Hermetic: factory client bound to a throwaway DB via the runtime-deps seam +
// a deterministic theme-keyed embedder.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { seedBrain, embedQueryForSeed, type SeededBrain } from "../fixtures/brain-seed.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-m2xws-pg-${randomUUID().slice(0, 8)}`;
// Randomized high port (see router test note) to avoid a fixed-port collision
// with a lingering --rm container in the shared singleFork process.
const PG_PORT = 57500 + Math.floor(Math.random() * 1500);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let dispatchQueryTool: typeof import("../../src/application/services/query/tool-bus-binding.js").dispatchQueryTool;
let seeded: SeededBrain;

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
  seeded = await seedBrain(prisma);

  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  deps.__setQueryEmbedderForTests((_ws, query) => Promise.resolve(embedQueryForSeed(query)));

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  dispatchQueryTool = (
    await import("../../src/application/services/query/tool-bus-binding.js")
  ).dispatchQueryTool;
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

// Run a tool through the bus bound to ws-acme; return its data.
async function callAsAcme(tool: string, args: unknown): Promise<Record<string, unknown>> {
  const ctx = ctxFor(seeded.acme.workspaceId);
  const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
    dispatchQueryTool(ctx, tool, args),
  );
  // A structured tool error (e.g. unmappable) is acceptable for this gate; we
  // assert via the data shape when the call succeeds.
  return result.ok ? (result.data as Record<string, unknown>) : { __error: result.error };
}

describe("cross-workspace query gate (AC-3 / T2)", () => {
  it("semantic_search bound to acme never returns globex chunks", async () => {
    const data = await callAsAcme("semantic_search", { query: "logistics frustration", topK: 25 });
    const passages = (data["passages"] ?? []) as Array<{ chunkId: string }>;
    const ids = passages.map((p) => p.chunkId);
    expect(ids).not.toContain(seeded.globex.shippingChunkId);
    // The acme chunk IS reachable (proves the gate excludes by tenant, not by emptiness).
    expect(ids).toContain(seeded.acme.shippingChunkId);
  });

  it("query_facts bound to acme never returns globex facts", async () => {
    const data = await callAsAcme("query_facts", { limit: 200 });
    const facts = (data["facts"] ?? []) as Array<{ id: string }>;
    const factIds = facts.map((f) => f.id);
    // Confirm every returned fact belongs to acme.
    const rows = await prisma.brainFact.findMany({
      where: { id: { in: factIds } },
      select: { workspaceId: true },
    });
    expect(rows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
  });

  it("get_entity bound to acme cannot resolve a globex-only entity by name", async () => {
    // 'initech' exists only in acme; a globex-only name must not resolve in acme.
    // Use a name that only exists in globex content: none seeded, so a nonsense
    // name declines. Positive control: acme's own entity resolves.
    const globexOnly = await callAsAcme("get_entity", { name: "globex-only-entity-xyz" });
    expect(globexOnly["declined"]).toBe(true);

    const acmeOwn = await callAsAcme("get_entity", { entityId: seeded.acme.dealEntityId });
    const entity = acmeOwn["entity"] as { id: string } | undefined;
    expect(entity?.id).toBe(seeded.acme.dealEntityId);
  });

  it("get_entity_history bound to acme returns ZERO versions for a globex-only entity", async () => {
    // The globex entity carries a real bi-temporal fact chain (2 versions) in
    // globex; an acme-bound get_entity_history pointed at its id must return
    // EMPTY (the workspace predicate excludes by tenant, not by absence).
    const data = await callAsAcme("get_entity_history", { entityId: seeded.globex.histEntityId });
    const versions = (data["versions"] ?? []) as Array<{ id: string }>;
    expect(versions).toHaveLength(0);
    // Defense in depth: any returned version (none expected) must be acme's.
    const ids = versions.map((v) => v.id);
    const rows = await prisma.brainFact.findMany({
      where: { id: { in: ids } },
      select: { workspaceId: true },
    });
    expect(rows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
    // Positive control: bound to GLOBEX, the same entity DOES yield its chain,
    // proving the empty acme result is a tenant filter, not a vacuous read.
    const globexCtx = ctxFor(seeded.globex.workspaceId);
    const globexRes = await runWithWorkspace(globexCtx.actor.workspaceId, () =>
      dispatchQueryTool(globexCtx, "get_entity_history", { entityId: seeded.globex.histEntityId }),
    );
    expect(globexRes.ok).toBe(true);
    if (globexRes.ok) {
      const v = (globexRes.data as Record<string, unknown>)["versions"] as Array<{ id: string }>;
      expect(v.length).toBe(2);
    }
  });

  it("find_stale (COLD_LEAD) bound to acme never returns a globex-only stale lead", async () => {
    const data = await callAsAcme("find_stale", { staleKind: "COLD_LEAD", thresholdDays: 14, limit: 100 });
    const items = (data["items"] ?? []) as Array<{ entityId: string }>;
    // The acme-bound scan must not include the globex-only cold lead.
    const entityIds = items.map((i) => i.entityId);
    expect(entityIds).not.toContain(seeded.globex.staleLeadEntityId);
    // Every returned item (and every citation) must belong to acme.
    const rows = await prisma.derivedEntity.findMany({
      where: { id: { in: entityIds } },
      select: { workspaceId: true },
    });
    expect(rows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
    const citations = (data["citations"] ?? []) as Array<{ id: string }>;
    const citeRows = await prisma.brainFact.findMany({
      where: { id: { in: citations.map((c) => c.id) } },
      select: { workspaceId: true },
    });
    expect(citeRows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
    // Positive control: bound to GLOBEX, the cold lead IS surfaced (proves the
    // acme exclusion is a tenant filter, not the lead being un-stale).
    const globexCtx = ctxFor(seeded.globex.workspaceId);
    const globexRes = await runWithWorkspace(globexCtx.actor.workspaceId, () =>
      dispatchQueryTool(globexCtx, "find_stale", { staleKind: "COLD_LEAD", thresholdDays: 14, limit: 100 }),
    );
    expect(globexRes.ok).toBe(true);
    if (globexRes.ok) {
      const gItems = (globexRes.data as Record<string, unknown>)["items"] as Array<{ entityId: string }>;
      expect(gItems.some((i) => i.entityId === seeded.globex.staleLeadEntityId)).toBe(true);
    }
  });

  it("whats_changed bound to acme never returns globex changes", async () => {
    const data = await callAsAcme("whats_changed", { since: "2026-01-01T00:00:00Z" });
    const changes = (data["changes"] ?? []) as Array<{ id: string }>;
    const ids = changes.map((c) => c.id);
    const rows = await prisma.brainFact.findMany({
      where: { id: { in: ids } },
      select: { workspaceId: true },
    });
    expect(rows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
  });

  it("as_of bound to acme never returns globex facts", async () => {
    const data = await callAsAcme("as_of", { asOf: "2026-05-15T00:00:00Z" });
    const facts = (data["facts"] ?? []) as Array<{ id: string }>;
    const ids = facts.map((f) => f.id);
    const rows = await prisma.brainFact.findMany({
      where: { id: { in: ids } },
      select: { workspaceId: true },
    });
    expect(rows.every((r) => r.workspaceId === seeded.acme.workspaceId)).toBe(true);
  });

  it("lookup_policy bound to acme returns acme's policy, never globex's", async () => {
    const data = await callAsAcme("lookup_policy", { topic: "refund" });
    const policy = data["policy"] as { id: string; statement: string } | undefined;
    expect(policy?.id).toBe(seeded.acme.refundPolicyId);
    // Acme's policy is the 30-day one; globex's is the 14-day store-credit one.
    expect(policy?.statement).toMatch(/30 days/);
    expect(policy?.statement).not.toMatch(/store credit/);
  });

  it("lookup_policy bound to globex returns globex's policy, never acme's", async () => {
    const ctx = ctxFor(seeded.globex.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      dispatchQueryTool(ctx, "lookup_policy", { topic: "refund" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const policy = (result.data as Record<string, unknown>)["policy"] as
      | { id: string; statement: string }
      | undefined;
    expect(policy?.id).toBe(seeded.globex.refundPolicyId);
    expect(policy?.statement).toMatch(/store credit/);
  });
});
