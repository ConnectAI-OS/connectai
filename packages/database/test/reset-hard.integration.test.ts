// Integration test for the deploy-time hard reset (prisma/reset-hard.ts) against a throwaway Postgres.
// Proves the three load-bearing safety properties end-to-end:
//   1. armed token -> the public schema (app tables) is dropped, and the token is recorded.
//   2. SAME token again -> NO re-wipe (a sentinel created after the first reset survives): a stale env
//      var left set across deploys cannot repeatedly destroy data.
//   3. empty token -> no-op.
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import { createPrismaClient, type PrismaClient } from "../src/index.js";
import { hardReset } from "../prisma/reset-hard.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

beforeAll(async () => {
  harness = await startThrowawayPg();
  prisma = createPrismaClient(harness.databaseUrl);
}, 180_000);

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } finally {
    stopThrowawayPg(harness);
  }
});

async function tableExists(name: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ t: string | null }>>(
    `SELECT to_regclass('public."${name}"')::text AS t`,
  );
  return rows[0]?.t != null;
}

describe("hardReset (deploy-time DB wipe)", () => {
  it("wipes the schema once, then is idempotent for the same token, and is a no-op without a token", async () => {
    const TOKEN = "reset-test-token-1";

    // The migrated DB has app tables. Workspace is our pre-reset sentinel.
    expect(await tableExists("Workspace")).toBe(true);

    // 1. Armed: the wipe drops public (Workspace gone) and records the token.
    const first = await hardReset(prisma, TOKEN);
    expect(first).toEqual({ reset: true, reason: "armed" });
    expect(await tableExists("Workspace")).toBe(false);
    expect(await tableExists("_DbResetMarker")).toBe(true);

    // Plant a sentinel that a second wipe WOULD destroy.
    await prisma.$executeRawUnsafe(`CREATE TABLE public."_sentinel" (id int)`);
    expect(await tableExists("_sentinel")).toBe(true);

    // 2. Same token again: skipped (already consumed), the sentinel SURVIVES.
    const second = await hardReset(prisma, TOKEN);
    expect(second).toEqual({ reset: false, reason: "already-consumed" });
    expect(await tableExists("_sentinel")).toBe(true);

    // 3. Empty token: no-op, sentinel still there.
    const none = await hardReset(prisma, "");
    expect(none).toEqual({ reset: false, reason: "no-token" });
    expect(await tableExists("_sentinel")).toBe(true);

    // A NEW token re-arms the wipe (drops the sentinel).
    const third = await hardReset(prisma, "reset-test-token-2");
    expect(third).toEqual({ reset: true, reason: "armed" });
    expect(await tableExists("_sentinel")).toBe(false);
  });
});
