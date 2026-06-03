// F7 chain-verify + append-only tests.
//
//   - chain-verify: append a sequence -> verifyWorkspaceChain = MATCH;
//     mutate a stored integrityHash via raw SQL (session_replication_role=replica
//     to bypass the append-only trigger) -> DIVERGE reporting the row id.
//   - append-only: UPDATE / DELETE on ActionLedgerEntry raises the trigger
//     exception (the trigger fires under the normal replication role).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startThrowawayPg,
  stopThrowawayPg,
  type PgHarness,
} from "../helpers/pg.js";
import { seedWorkspace, type SeededWorkspace } from "../helpers/seed.js";
import type {
  PrismaClient,
  appendLedgerEntry as AppendFn,
  verifyWorkspaceChain as VerifyFn,
} from "../../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;
let seeded: SeededWorkspace;
let appendLedgerEntry: typeof AppendFn;
let verifyWorkspaceChain: typeof VerifyFn;

async function append(actionType: string, outcome: "SUCCESS" | "FAILED") {
  return prisma.$transaction((tx) =>
    appendLedgerEntry(tx, {
      workspaceId: seeded.workspaceId,
      connectionId: seeded.connectionId,
      proposedActionId: null,
      approvedByUserId: seeded.userId,
      actor: `USER:${seeded.userId}`,
      actionType,
      inputSummary: { to: "[REDACTED:1-recipients]", body: "[REDACTED:body]" },
      bodySnapshot: "[REDACTED:body]",
      outcome,
    }),
  );
}

beforeAll(async () => {
  harness = await startThrowawayPg();
  process.env["DATABASE_URL"] = harness.databaseUrl;
  process.env["NODE_ENV"] = "test";
  const db = await import("../../src/index.js");
  prisma = db.createPrismaClient(harness.databaseUrl);
  appendLedgerEntry = db.appendLedgerEntry;
  verifyWorkspaceChain = db.verifyWorkspaceChain;
  seeded = await seedWorkspace(prisma, "chain-verify-ws");
});

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  stopThrowawayPg(harness);
});

describe("verifyWorkspaceChain (integration)", () => {
  it("returns MATCH after a sequence of appends, with each prevHash chaining", async () => {
    const r1 = await append("draft_and_send_email", "SUCCESS");
    const r2 = await append("create_or_update_calendar_event", "SUCCESS");
    const r3 = await append("draft_and_send_email", "FAILED");

    // The chain links: each prevHash equals the prior integrityHash.
    expect(r1.prevHash).toBeNull();
    expect(r2.prevHash).toBe(r1.integrityHash);
    expect(r3.prevHash).toBe(r2.integrityHash);

    const result = await verifyWorkspaceChain(prisma, seeded.workspaceId);
    expect(result.outcome).toBe("MATCH");
    expect(result.divergentRowIds).toEqual([]);
    expect(result.rowsChecked).toBe(3);
  });

  it("returns DIVERGE with the tampered row id after a stored hash is mutated", async () => {
    // Tamper the LAST row so no downstream row's recompute cascades off the
    // mutated link (a mutated middle link legitimately also fails the NEXT
    // row's recompute, since that row's prevHash was the original). Tampering
    // the tail isolates the divergence to exactly the tampered row.
    const rows = await prisma.actionLedgerEntry.findMany({
      where: { workspaceId: seeded.workspaceId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    const targetId = rows[rows.length - 1]!.id;

    // Bypass the append-only trigger with session_replication_role=replica
    // (simulates a superuser-level tamper). The verifier must still catch it.
    await prisma.$executeRawUnsafe(`SET session_replication_role = replica`);
    await prisma.$executeRawUnsafe(
      `UPDATE "ActionLedgerEntry" SET "integrityHash" = 'tampered-hash' WHERE id = '${targetId}'`,
    );
    await prisma.$executeRawUnsafe(`SET session_replication_role = origin`);

    const result = await verifyWorkspaceChain(prisma, seeded.workspaceId);
    expect(result.outcome).toBe("DIVERGE");
    expect(result.divergentRowIds).toContain(targetId);
    // Only the tampered row diverges (the next row's prevHash uses the STORED
    // hash, so an intact downstream row still matches).
    expect(result.divergentRowIds).toHaveLength(1);
  });

  it("returns EMPTY for a workspace with no ledger rows", async () => {
    const empty = await seedWorkspace(prisma, "empty-ws");
    const result = await verifyWorkspaceChain(prisma, empty.workspaceId);
    expect(result.outcome).toBe("EMPTY");
    expect(result.rowsChecked).toBe(0);
  });
});

describe("append-only trigger (integration)", () => {
  it("raises on UPDATE of an ActionLedgerEntry", async () => {
    const row = await prisma.actionLedgerEntry.findFirst({
      where: { workspaceId: seeded.workspaceId },
      select: { id: true },
    });
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "ActionLedgerEntry" SET "actor" = 'x' WHERE id = '${row!.id}'`,
      ),
    ).rejects.toThrow(/append-only/i);
  });

  it("raises on DELETE of an ActionLedgerEntry", async () => {
    const row = await prisma.actionLedgerEntry.findFirst({
      where: { workspaceId: seeded.workspaceId },
      select: { id: true },
    });
    await expect(
      prisma.$executeRawUnsafe(
        `DELETE FROM "ActionLedgerEntry" WHERE id = '${row!.id}'`,
      ),
    ).rejects.toThrow(/append-only/i);
  });
});
