// F7 concurrent-write test (the load-bearing proof).
//
// Fire N parallel appendLedgerEntry in ONE workspace and assert a STRICT linear
// chain: no two rows share a prevHash, and each non-genesis prevHash matches
// exactly one prior integrityHash. The per-workspace advisory lock is what makes
// this hold: it serializes read-head + append so two concurrent appends cannot
// both read the same head.
//
// Then demonstrate that WITHOUT the lock the same workload would FORK the chain
// (multiple rows reading the same head), proving the lock load-bears. The
// no-lock variant replicates appendLedgerEntry's body minus the
// pg_advisory_xact_lock line.
//
// cc-3 BACKSTOP: with the partial unique indexes
// (action_ledger_workspace_prevhash_unique / _genesis_unique) in place, the
// forking no-lock writes can no longer all COMMIT: the colliding ones (a shared
// prevHash or a second genesis row) are rejected by the DB with a unique
// violation. So the no-lock test now asserts that (a) at least one write was
// rejected by the backstop AND (b) the rows that DID commit are a strict linear
// chain (no fork survived). This proves the unique index hard-stops a fork even
// if the advisory lock is bypassed.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startThrowawayPg,
  stopThrowawayPg,
  type PgHarness,
} from "../helpers/pg.js";
import { seedWorkspace, type SeededWorkspace } from "../helpers/seed.js";
import type {
  PrismaClient,
  Prisma,
  appendLedgerEntry as AppendFn,
  computeIntegrityHash as ComputeFn,
} from "../../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;
let appendLedgerEntry: typeof AppendFn;
let computeIntegrityHash: typeof ComputeFn;

const N = 24;

beforeAll(async () => {
  harness = await startThrowawayPg();
  process.env["DATABASE_URL"] = harness.databaseUrl;
  process.env["NODE_ENV"] = "test";
  const db = await import("../../src/index.js");
  prisma = db.createPrismaClient(harness.databaseUrl);
  appendLedgerEntry = db.appendLedgerEntry;
  computeIntegrityHash = db.computeIntegrityHash;
});

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  stopThrowawayPg(harness);
});

/**
 * Append WITHOUT the advisory lock (replicates the body minus the lock).
 * Returns true if the write committed, false if it was rejected by a unique
 * violation (the cc-3 backstop catching a fork). Any other error rethrows.
 */
async function appendWithoutLock(
  seeded: SeededWorkspace,
  i: number,
): Promise<boolean> {
  try {
    await appendWithoutLockInner(seeded, i);
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false; // the backstop rejected a fork
    throw e;
  }
}

/** Postgres unique_violation is SQLSTATE 23505 (Prisma surfaces code P2002). */
function isUniqueViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: string })?.code;
  return code === "P2002" || /23505|unique constraint/i.test(msg);
}

async function appendWithoutLockInner(
  seeded: SeededWorkspace,
  i: number,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // NO pg_advisory_xact_lock here -- this is the forking variant.
    const head = await tx.actionLedgerEntry.findFirst({
      where: { workspaceId: seeded.workspaceId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { integrityHash: true },
    });
    const prevHash = head?.integrityHash ?? null;
    const createdAt = new Date();
    const integrityHash = computeIntegrityHash(prevHash, {
      actionType: "draft_and_send_email",
      inputSummary: { i },
      bodySnapshot: "[REDACTED:body]",
      outcome: "SUCCESS",
      createdAt,
    });
    await tx.actionLedgerEntry.create({
      data: {
        workspaceId: seeded.workspaceId,
        connectionId: seeded.connectionId,
        proposedActionId: null,
        approvedByUserId: seeded.userId,
        actor: `USER:${seeded.userId}`,
        actionType: "draft_and_send_email",
        inputSummary: { i } as Prisma.InputJsonValue,
        bodySnapshot: "[REDACTED:body]",
        outcome: "SUCCESS",
        prevHash,
        integrityHash,
        createdAt,
      },
      select: { id: true },
    });
  });
}

function countSharedPrevHashes(
  rows: Array<{ prevHash: string | null; integrityHash: string }>,
): { maxShared: number; genesisCount: number } {
  const byPrev = new Map<string | null, number>();
  for (const r of rows) {
    byPrev.set(r.prevHash, (byPrev.get(r.prevHash) ?? 0) + 1);
  }
  const genesisCount = byPrev.get(null) ?? 0;
  let maxShared = 0;
  for (const [prev, count] of byPrev) {
    if (prev === null) continue;
    if (count > maxShared) maxShared = count;
  }
  return { maxShared, genesisCount };
}

describe("concurrent appendLedgerEntry under the advisory lock (integration)", () => {
  it("produces a STRICT linear chain: no two rows share a prevHash", async () => {
    const seeded = await seedWorkspace(prisma, "concurrent-locked-ws");

    // Fire N appends in parallel against the same workspace.
    await Promise.all(
      Array.from({ length: N }, (_unused, i) =>
        prisma.$transaction((tx) =>
          appendLedgerEntry(tx, {
            workspaceId: seeded.workspaceId,
            connectionId: seeded.connectionId,
            proposedActionId: null,
            approvedByUserId: seeded.userId,
            actor: `USER:${seeded.userId}`,
            actionType: "draft_and_send_email",
            inputSummary: { i } as Prisma.InputJsonValue,
            bodySnapshot: "[REDACTED:body]",
            outcome: "SUCCESS",
          }),
        ),
      ),
    );

    const rows = await prisma.actionLedgerEntry.findMany({
      where: { workspaceId: seeded.workspaceId },
      select: { prevHash: true, integrityHash: true },
    });
    expect(rows).toHaveLength(N);

    const { maxShared, genesisCount } = countSharedPrevHashes(rows);

    // STRICT linear chain: exactly one genesis row (prevHash === null) and no
    // non-genesis prevHash is shared by more than one row.
    expect(genesisCount).toBe(1);
    expect(maxShared).toBe(1);

    // Each non-genesis prevHash matches exactly one prior integrityHash, and
    // every integrityHash is unique (a true chain, no duplicate links).
    const allHashes = new Set(rows.map((r) => r.integrityHash));
    expect(allHashes.size).toBe(N);
    for (const r of rows) {
      if (r.prevHash === null) continue;
      expect(allHashes.has(r.prevHash)).toBe(true);
    }
  });
});

describe("WITHOUT the advisory lock, the cc-3 unique-index backstop hard-stops forks", () => {
  it("rejects the forking writes and leaves a strict linear chain", async () => {
    const seeded = await seedWorkspace(prisma, "concurrent-unlocked-ws");

    // Fire N appends in parallel WITHOUT the lock. Without serialization many
    // reads see the same head and try to write the same prevHash (or a second
    // genesis row). The cc-3 partial unique indexes reject those colliding
    // writes; appendWithoutLock returns false for a rejected one.
    const committed = await Promise.all(
      Array.from({ length: N }, (_unused, i) => appendWithoutLock(seeded, i)),
    );
    const committedCount = committed.filter(Boolean).length;
    const rejectedCount = committed.filter((c) => !c).length;

    // (a) At least one forking write was rejected by the backstop. (Without the
    // unique index every write would commit and the chain would fork; the index
    // is what turns a fork into a hard DB error.)
    expect(rejectedCount).toBeGreaterThanOrEqual(1);

    const rows = await prisma.actionLedgerEntry.findMany({
      where: { workspaceId: seeded.workspaceId },
      select: { prevHash: true, integrityHash: true },
    });
    // Only the non-rejected writes persisted.
    expect(rows).toHaveLength(committedCount);

    // (b) No fork survived: exactly one genesis row and no shared prevHash.
    const { maxShared, genesisCount } = countSharedPrevHashes(rows);
    expect(genesisCount).toBe(1);
    expect(maxShared).toBe(1);
  });
});
