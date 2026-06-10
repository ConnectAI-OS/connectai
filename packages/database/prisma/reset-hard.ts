// GUARDED, deploy-time HARD RESET of the database. Runs on the api container boot BEFORE db:migrate
// (Dockerfile CMD), so the sequence is: db:reset (drop, if armed) -> db:migrate (rebuild all 46
// migrations + manual indexes/views/rls) -> db:seed:catalog (reseed the 17 ConnectorTypes) -> start.
//
// WHAT IT DOES (only when armed): drops the `public` schema (every app table + data + the `vector`
// extension) AND the `pgboss` schema (the job queue, recreated by loop-svc on its next boot), then
// recreates an empty `public`. The subsequent db:migrate rebuilds the schema from scratch.
//
// SAFETY (this is destructive and irreversible):
//   1. NO-OP by default: does nothing unless COBRAIN_DB_HARD_RESET_TOKEN is set to a non-empty value.
//      So leaving this step permanently in the boot CMD is safe; a normal deploy never wipes.
//   2. IDEMPOTENT PER TOKEN: after a reset it records the token in public._DbResetMarker, and a token
//      already present there is skipped. So a stale env var left set across many deploys wipes EXACTLY
//      ONCE, never repeatedly. To intentionally wipe again, set the env var to a NEW token value.
//   3. SINGLE-FLIGHT: the drop runs under a transaction-scoped advisory lock, so N concurrently
//      booting api replicas cannot race the drop (the losers acquire the lock after, see the token
//      consumed, and skip).
//   4. LOUD: every branch logs, so an armed wipe is visible (and diagnosable) in the deploy logs.
//
// No em dashes (CLAUDE.md).

import { PrismaClient } from "../src/generated/prisma/index.js";

// A fixed advisory-lock key so all replicas serialize on the same lock (any constant works).
const RESET_LOCK_KEY = 776_2532;
const ENV_TOKEN = "COBRAIN_DB_HARD_RESET_TOKEN";

export type ResetReason = "no-token" | "already-consumed" | "armed";

// Pure decision: should we wipe? Kept separate from the SQL so the safety-critical branch logic is
// unit-tested without a database.
export function decideReset(token: string, consumed: boolean): { reset: boolean; reason: ResetReason } {
  if (token.trim().length === 0) return { reset: false, reason: "no-token" };
  if (consumed) return { reset: false, reason: "already-consumed" };
  return { reset: true, reason: "armed" };
}

// Has this token already wiped the DB? to_regclass returns NULL (no error) when the marker table does
// not exist yet (a fresh DB or a pre-marker schema), so the check never aborts the transaction.
async function tokenConsumed(tx: PrismaClient, token: string): Promise<boolean> {
  const reg = await tx.$queryRawUnsafe<Array<{ t: string | null }>>(
    `SELECT to_regclass('public."_DbResetMarker"')::text AS t`,
  );
  if (!reg[0]?.t) return false;
  const rows = await tx.$queryRawUnsafe<Array<{ one: number }>>(
    `SELECT 1 AS one FROM public."_DbResetMarker" WHERE token = $1 LIMIT 1`,
    token,
  );
  return rows.length > 0;
}

// Perform the guarded reset against the given client. Returns the decision actually taken. Exported so
// the integration test can drive it against a throwaway Postgres and assert the wipe + the idempotency.
export async function hardReset(
  prisma: PrismaClient,
  token: string,
): Promise<{ reset: boolean; reason: ResetReason }> {
  if (token.trim().length === 0) {
    return { reset: false, reason: "no-token" };
  }
  // The whole check-then-drop runs in one interactive transaction holding a txn-scoped advisory lock,
  // so it is single-flight across replicas and the lock auto-releases on commit. DDL is transactional
  // in Postgres, so the drop + recreate + marker insert commit atomically (or roll back together).
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${RESET_LOCK_KEY})`);
      const decision = decideReset(token, await tokenConsumed(tx as PrismaClient, token));
      if (!decision.reset) return decision;

      await tx.$executeRawUnsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
      await tx.$executeRawUnsafe(`DROP SCHEMA IF EXISTS pgboss CASCADE`);
      await tx.$executeRawUnsafe(`CREATE SCHEMA public`);
      // Restore the conventional default grant on a freshly recreated public schema so the subsequent
      // migrate (and the least-privilege role grants in manual-rls.sql) apply cleanly.
      await tx.$executeRawUnsafe(`GRANT ALL ON SCHEMA public TO public`);
      // Record the token so this exact token cannot wipe again on a later boot.
      await tx.$executeRawUnsafe(
        `CREATE TABLE public."_DbResetMarker" (token text PRIMARY KEY, "resetAt" timestamptz NOT NULL DEFAULT now())`,
      );
      await tx.$executeRawUnsafe(`INSERT INTO public."_DbResetMarker" (token) VALUES ($1)`, token);
      return decision;
    },
    { timeout: 120_000 },
  );
}

async function main(): Promise<void> {
  const token = (process.env[ENV_TOKEN] ?? "").trim();
  if (token.length === 0) {
    console.log(`[db:reset] ${ENV_TOKEN} not set; skipping hard reset (normal boot).`);
    return;
  }
  const prisma = new PrismaClient();
  try {
    console.warn(`[db:reset] ${ENV_TOKEN} is set (token=${token}); evaluating hard reset...`);
    const outcome = await hardReset(prisma, token);
    if (outcome.reset) {
      console.warn(
        `[db:reset] HARD RESET DONE (token=${token}): dropped public + pgboss schemas. ` +
          `db:migrate will rebuild the schema; db:seed:catalog will reseed the catalog.`,
      );
    } else {
      console.log(
        `[db:reset] no wipe (reason=${outcome.reason}). ` +
          (outcome.reason === "already-consumed"
            ? "This token already reset the DB; set a NEW token value to wipe again."
            : ""),
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

// Run as a script (tsx prisma/reset-hard.ts), but not when imported by a test.
const invokedDirectly =
  typeof process.argv[1] === "string" && process.argv[1].endsWith("reset-hard.ts");
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[db:reset] failed:", err);
    process.exit(1);
  });
}
