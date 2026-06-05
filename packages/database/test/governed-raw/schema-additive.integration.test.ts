// S1 (governed-raw storage + schema) additive-column proof.
//
// The governed-raw posture (.claude/rules/database.md section 2) makes
// Chunk.rawText a durable retrieval substrate, with retention (expiresAt,
// purgedAt) and ACT-R counters (lastAccessedAt, accessCount), and adds a
// weighted/reinforced EntityEdge for the prism link graph (section 2, ACT-R /
// graph metadata).
//
// This is the TDD anchor for S1: it inserts a Chunk carrying the five new
// columns and an EntityEdge carrying the two new columns, reads them back, and
// asserts the values round-trip. It ALSO asserts APP-LEVEL workspace-scoped
// filtering of the new columns: a query scoped with `where: { workspaceId }`
// returns only the owning workspace's rows. This is application-level filtering,
// NOT Postgres row-level security: it does not prove RLS isolation of rawText.
// True RLS isolation (a least-privilege role + RLS policies enforcing the
// per-tenant boundary on the raw zone) is covered when raw writing lands in S2.
// Before the schema change this FAILS (the columns do not exist); after the
// additive migration it PASSES.
//
// It additionally proves the new GIN FTS index over Chunk.rawText is actually
// used (Bitmap Index Scan via the index, not a seq scan) on a seeded table.
//
// Throwaway pgvector container with migrations + manual-indexes applied.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startThrowawayPg,
  stopThrowawayPg,
  type PgHarness,
} from "../helpers/pg.js";
import type { PrismaClient } from "../../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

interface SeededWorkspaceWithGraph {
  workspaceId: string;
  episodeId: string;
  fromEntityId: string;
  toEntityId: string;
}

// Seed a Workspace + Connection + Episode + two DerivedEntity rows (the FK
// prerequisites for a Chunk and an EntityEdge), without an ALS context so the
// tenancy backstop does not assert these setup writes.
async function seedGraph(
  client: PrismaClient,
  label: string,
): Promise<SeededWorkspaceWithGraph> {
  const ws = await client.workspace.create({ data: { name: label } });
  const connectorType = await client.connectorType.create({
    data: {
      key: `gmail-${ws.id}`,
      mechanism: "API",
      capabilities: {},
      tosRisk: "LOW",
      displayName: "Gmail",
    },
  });
  const connection = await client.connection.create({
    data: {
      workspaceId: ws.id,
      connectorTypeId: connectorType.id,
      status: "READY",
      config: {},
    },
  });
  const episode = await client.episode.create({
    data: {
      workspaceId: ws.id,
      connectionId: connection.id,
      provider: "gmail",
      externalId: `ext-${ws.id}`,
      kind: "EMAIL_THREAD",
      occurredAt: new Date(),
      breadcrumb: { provider: "gmail", externalId: `ext-${ws.id}` },
    },
  });
  const fromEntity = await client.derivedEntity.create({
    data: {
      workspaceId: ws.id,
      entityKey: `from-${ws.id}`,
      kind: "PERSON",
      attributes: {},
      breadcrumb: { provider: "gmail", externalId: `from-${ws.id}` },
    },
  });
  const toEntity = await client.derivedEntity.create({
    data: {
      workspaceId: ws.id,
      entityKey: `to-${ws.id}`,
      kind: "CUSTOMER",
      attributes: {},
      breadcrumb: { provider: "gmail", externalId: `to-${ws.id}` },
    },
  });
  return {
    workspaceId: ws.id,
    episodeId: episode.id,
    fromEntityId: fromEntity.id,
    toEntityId: toEntity.id,
  };
}

beforeAll(async () => {
  harness = await startThrowawayPg();
  process.env["DATABASE_URL"] = harness.databaseUrl;
  process.env["NODE_ENV"] = "test";
  const db = await import("../../src/index.js");
  prisma = db.createPrismaClient(harness.databaseUrl);
}, 180_000);

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  stopThrowawayPg(harness);
});

describe("governed-raw additive schema (S1)", () => {
  it("Chunk round-trips rawText + retention + ACT-R counters", async () => {
    const g = await seedGraph(prisma, "gr-chunk-ws");
    const expiresAt = new Date(Date.now() + 86_400_000);
    const lastAccessedAt = new Date(Date.now() - 3_600_000);

    const created = await prisma.chunk.create({
      data: {
        workspaceId: g.workspaceId,
        episodeId: g.episodeId,
        derivedText: "derived distillation",
        rawText: "Invoice INV-4471 is overdue. Please remit $2,300 by Friday.",
        breadcrumb: { provider: "gmail", externalId: g.episodeId },
        expiresAt,
        lastAccessedAt,
        accessCount: 3,
      },
    });

    const read = await prisma.chunk.findUniqueOrThrow({ where: { id: created.id } });
    expect(read.rawText).toBe(
      "Invoice INV-4471 is overdue. Please remit $2,300 by Friday.",
    );
    expect(read.expiresAt?.toISOString()).toBe(expiresAt.toISOString());
    expect(read.purgedAt).toBeNull();
    expect(read.lastAccessedAt?.toISOString()).toBe(lastAccessedAt.toISOString());
    expect(read.accessCount).toBe(3);

    // Default ACT-R counter is 0 when not supplied.
    const bare = await prisma.chunk.create({
      data: {
        workspaceId: g.workspaceId,
        episodeId: g.episodeId,
        derivedText: "bare",
        breadcrumb: { provider: "gmail", externalId: g.episodeId },
      },
    });
    const bareRead = await prisma.chunk.findUniqueOrThrow({ where: { id: bare.id } });
    expect(bareRead.rawText).toBeNull();
    expect(bareRead.accessCount).toBe(0);
    expect(bareRead.expiresAt).toBeNull();
  });

  it("EntityEdge round-trips weight + lastReinforcedAt (and weight defaults to 1)", async () => {
    const g = await seedGraph(prisma, "gr-edge-ws");
    const lastReinforcedAt = new Date(Date.now() - 7_200_000);

    const edge = await prisma.entityEdge.create({
      data: {
        workspaceId: g.workspaceId,
        fromEntityId: g.fromEntityId,
        toEntityId: g.toEntityId,
        kind: "WORKS_WITH",
        weight: 4.5,
        lastReinforcedAt,
      },
    });
    const read = await prisma.entityEdge.findUniqueOrThrow({ where: { id: edge.id } });
    expect(read.weight).toBe(4.5);
    expect(read.lastReinforcedAt?.toISOString()).toBe(lastReinforcedAt.toISOString());

    const bare = await prisma.entityEdge.create({
      data: {
        workspaceId: g.workspaceId,
        fromEntityId: g.fromEntityId,
        toEntityId: g.toEntityId,
        kind: "MENTIONS",
      },
    });
    const bareRead = await prisma.entityEdge.findUniqueOrThrow({ where: { id: bare.id } });
    expect(bareRead.weight).toBe(1);
    expect(bareRead.lastReinforcedAt).toBeNull();
  });

  // App-level workspace-scoped filtering of the new raw column (NOT RLS). Asserts that a query
  // scoped with `where: { workspaceId }` returns only the owning workspace's chunk and never the
  // other workspace's row. This proves application-level filtering of rawText, not Postgres
  // row-level-security isolation; RLS isolation of rawText is covered when raw writing lands in S2.
  it("workspace-scoped filtering: a query for one workspace does not return the other workspace's raw chunk (app-level, not RLS)", async () => {
    const a = await seedGraph(prisma, "gr-tenant-a");
    const b = await seedGraph(prisma, "gr-tenant-b");

    const chunkA = await prisma.chunk.create({
      data: {
        workspaceId: a.workspaceId,
        episodeId: a.episodeId,
        derivedText: "tenant A derived",
        rawText: "tenant A secret raw body about SKU-A-9001",
        breadcrumb: { provider: "gmail", externalId: a.episodeId },
      },
    });

    // Scoped to workspace B: must not see A's chunk.
    const bView = await prisma.chunk.findMany({
      where: { workspaceId: b.workspaceId },
    });
    expect(bView.map((c) => c.id)).not.toContain(chunkA.id);

    // Scoped to workspace A: sees its own chunk with the raw body intact.
    const aView = await prisma.chunk.findMany({
      where: { workspaceId: a.workspaceId },
    });
    expect(aView.map((c) => c.id)).toContain(chunkA.id);
    expect(aView.find((c) => c.id === chunkA.id)?.rawText).toBe(
      "tenant A secret raw body about SKU-A-9001",
    );
  });

  it("the GIN FTS index over Chunk.rawText is used (Bitmap Index Scan, not seq scan)", async () => {
    const g = await seedGraph(prisma, "gr-fts-ws");
    // Seed > 1 row so the planner can prefer the index. force-disable seq scan
    // is NOT used; we want to prove the planner picks the index on a real table.
    const bodies = [
      "The quarterly logistics report flags shipping delays in the northeast.",
      "Invoice INV-7788 covers the consulting retainer for Q3 onboarding.",
      "Customer escalation: error code E-503 on the checkout gateway integration.",
      "Meeting notes: renewal terms for the enterprise contract were agreed.",
      "Reminder about the dad birthday gift idea, a vintage fountain pen.",
    ];
    for (let i = 0; i < bodies.length; i++) {
      // Repeat to give the table enough rows that a seq scan is not trivially chosen.
      for (let r = 0; r < 40; r++) {
        await prisma.chunk.create({
          data: {
            workspaceId: g.workspaceId,
            episodeId: g.episodeId,
            derivedText: `d-${i}-${r}`,
            rawText: bodies[i],
            breadcrumb: { provider: "gmail", externalId: g.episodeId },
          },
        });
      }
    }
    // ANALYZE so the planner has stats.
    await prisma.$executeRawUnsafe(`ANALYZE "Chunk"`);

    const plan = await prisma.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
      `EXPLAIN SELECT "id" FROM "Chunk"
       WHERE to_tsvector('english', coalesce("rawText", '')) @@ plainto_tsquery('english', $1)`,
      "fountain pen gift",
    );
    const planText = plan.map((r) => r["QUERY PLAN"]).join("\n");
    // The new GIN index by name, reached via a Bitmap Index Scan.
    expect(planText).toContain("Chunk_rawText_fts_idx");
    expect(planText).toContain("Bitmap Index Scan");
    expect(planText).not.toContain("Seq Scan");
  });
});
