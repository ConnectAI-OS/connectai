// Integration test for the deploy-time hard reset (prisma/reset-hard.ts) against a throwaway Postgres.
// Proves the load-bearing safety + correctness properties end-to-end:
//   1. An armed token drops the public app tables AND keeps the marker OUT of public (it lives in the
//      dedicated cobrain_reset schema), so the schema is genuinely empty for migrate.
//   2. THE P3005 FIX: after a wipe, `prisma migrate deploy` succeeds and rebuilds the schema (the v1 bug
//      left the marker in public, which made migrate deploy abort with P3005).
//   3. Idempotent: the SAME token does not re-wipe.
//   4. SELF-HEAL: a legacy public._DbResetMarker (the v1 artifact) is moved to cobrain_reset and dropped,
//      with no re-wipe for an already-consumed token, and is reconciled even with no token set.
// No em dashes (CLAUDE.md).

import { execSync } from "node:child_process";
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

async function tableExists(schema: string, name: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ t: string | null }>>(
    `SELECT to_regclass('"${schema}"."${name}"')::text AS t`,
  );
  return rows[0]?.t != null;
}

function migrateDeploy(databaseUrl: string): boolean {
  try {
    execSync(`DATABASE_URL='${databaseUrl}' npx prisma migrate deploy --schema prisma/schema.prisma`, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  }
}

describe("hardReset (deploy-time DB wipe)", () => {
  it("wipes public, keeps the marker in cobrain_reset (not public), and migrate deploy still rebuilds (P3005 fix)", async () => {
    // The migrated DB has app tables. Workspace is the pre-reset sentinel.
    expect(await tableExists("public", "Workspace")).toBe(true);

    const first = await hardReset(prisma, "reset-token-1");
    expect(first).toEqual({ reset: true, reason: "armed" });
    expect(await tableExists("public", "Workspace")).toBe(false);
    // THE FIX: the marker is NOT in public (that is what tripped P3005); it lives in cobrain_reset.
    expect(await tableExists("public", "_DbResetMarker")).toBe(false);
    expect(await tableExists("cobrain_reset", "_DbResetMarker")).toBe(true);

    // PROOF the P3005 bug is fixed: migrate deploy succeeds against the wiped DB and rebuilds the schema.
    expect(migrateDeploy(harness!.databaseUrl)).toBe(true);
    expect(await tableExists("public", "Workspace")).toBe(true);

    // Idempotent: the same token does not re-wipe (a sentinel planted after the wipe survives).
    await prisma.$executeRawUnsafe(`CREATE TABLE public."_sentinel" (id int)`);
    const second = await hardReset(prisma, "reset-token-1");
    expect(second).toEqual({ reset: false, reason: "already-consumed" });
    expect(await tableExists("public", "_sentinel")).toBe(true);
  });

  it("self-heals a v1-broken DB: a legacy public._DbResetMarker is moved to cobrain_reset and dropped, with no re-wipe for that token", async () => {
    // Simulate the v1 aftermath: the consume marker stuck in public for an already-used token.
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS public."_DbResetMarker"`);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE public."_DbResetMarker" (token text PRIMARY KEY, "resetAt" timestamptz NOT NULL DEFAULT now())`,
    );
    await prisma.$executeRawUnsafe(`INSERT INTO public."_DbResetMarker" (token) VALUES ('legacy-tok')`);
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public."_heal_sentinel" (id int)`);

    const outcome = await hardReset(prisma, "legacy-tok");

    // The legacy token is recognized as consumed (migrated into cobrain_reset) -> NO re-wipe.
    expect(outcome).toEqual({ reset: false, reason: "already-consumed" });
    expect(await tableExists("public", "_heal_sentinel")).toBe(true);
    // The legacy marker is removed from public (so migrate is unblocked) and preserved in cobrain_reset.
    expect(await tableExists("public", "_DbResetMarker")).toBe(false);
    const rows = await prisma.$queryRawUnsafe<Array<{ token: string }>>(
      `SELECT token FROM cobrain_reset."_DbResetMarker" WHERE token = 'legacy-tok'`,
    );
    expect(rows.length).toBe(1);
  });

  it("with NO token, reconciles a legacy marker but never wipes", async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS public."_DbResetMarker"`);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE public."_DbResetMarker" (token text PRIMARY KEY, "resetAt" timestamptz NOT NULL DEFAULT now())`,
    );
    await prisma.$executeRawUnsafe(`INSERT INTO public."_DbResetMarker" (token) VALUES ('orphan')`);
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public."_notoken_sentinel" (id int)`);

    const outcome = await hardReset(prisma, "");

    expect(outcome).toEqual({ reset: false, reason: "no-token" });
    expect(await tableExists("public", "_notoken_sentinel")).toBe(true);
    expect(await tableExists("public", "_DbResetMarker")).toBe(false); // legacy reconciled away
  });
});
