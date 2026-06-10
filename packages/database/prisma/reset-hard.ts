// GUARDED, deploy-time HARD RESET of the database. Runs on the api container boot BEFORE db:migrate
// (Dockerfile CMD), so the sequence is: db:reset (drop, if armed) -> db:migrate (rebuild all 46
// migrations + manual indexes/views/rls) -> db:seed:catalog (reseed the 17 ConnectorTypes) -> start.
//
// WHAT IT DOES (only when armed): drops the `public` schema (every app table + data + the `vector`
// extension) AND the `pgboss` schema (the job queue, recreated by loop-svc on its next boot), then
// recreates an empty `public`. The subsequent db:migrate rebuilds the schema from scratch.
//
// MARKER HOME (critical): the consume-once bookkeeping table lives in a DEDICATED `cobrain_reset` schema,
// NOT in `public`. v1 of this script put it in `public`, which left `public` non-empty after a wipe and
// made `prisma migrate deploy` abort with P3005 ("schema not empty"), so the rebuild never ran. Keeping
// the marker out of `public` means `public` is genuinely empty after a wipe and migrate deploy rebuilds
// cleanly. The dedicated schema also survives the wipe, so idempotency does not depend on re-creating it.
//
// SELF-HEAL: on EVERY boot (even with no token) the script reconciles any legacy `public._DbResetMarker`
// left by v1 (copies its tokens into `cobrain_reset` then drops it), so a DB stuck in the v1-broken
// state heals on the next deploy whether or not the wipe token is still set.
//
// SAFETY (this is destructive and irreversible):
//   1. NO WIPE by default: never drops anything unless COBRAIN_DB_HARD_RESET_TOKEN is a non-empty value.
//   2. IDEMPOTENT PER TOKEN: records the token in cobrain_reset._DbResetMarker and skips a token already
//      present, so a stale env var left set across deploys wipes EXACTLY ONCE. Set a NEW value to wipe
//      again.
//   3. SINGLE-FLIGHT: all of it runs under a txn-scoped advisory lock, so concurrent api replicas cannot
//      race the drop.
//   4. LOUD: every branch logs.
//
// No em dashes (CLAUDE.md).

import { PrismaClient } from "../src/generated/prisma/index.js";

// A fixed advisory-lock key so all replicas serialize on the same lock (any constant works).
const RESET_LOCK_KEY = 776_2532;
const ENV_TOKEN = "COBRAIN_DB_HARD_RESET_TOKEN";
const RESET_SCHEMA = "cobrain_reset";
const MARKER = `"${RESET_SCHEMA}"."_DbResetMarker"`;

export type ResetReason = "no-token" | "already-consumed" | "armed";

// Pure decision: should we wipe? Kept separate from the SQL so the safety-critical branch logic is
// unit-tested without a database.
export function decideReset(token: string, consumed: boolean): { reset: boolean; reason: ResetReason } {
  if (token.trim().length === 0) return { reset: false, reason: "no-token" };
  if (consumed) return { reset: false, reason: "already-consumed" };
  return { reset: true, reason: "armed" };
}

// The marker lives in its own schema so it survives a wipe and never makes `public` look non-empty.
async function ensureMarkerHome(tx: PrismaClient): Promise<void> {
  await tx.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${RESET_SCHEMA}"`);
  await tx.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS ${MARKER} (token text PRIMARY KEY, "resetAt" timestamptz NOT NULL DEFAULT now())`,
  );
}

// Self-heal: v1 stored the marker in `public`, which broke migrate deploy (P3005) after a wipe. Move any
// such legacy marker's tokens into the dedicated schema and drop it from `public`, so `public` is clean
// for migrate. to_regclass returns NULL (no error) when the legacy table is absent, so this is a no-op on
// a healthy DB. Runs inside the same advisory-locked transaction as the decision.
async function reconcileLegacyMarker(tx: PrismaClient): Promise<void> {
  const reg = await tx.$queryRawUnsafe<Array<{ t: string | null }>>(
    `SELECT to_regclass('public."_DbResetMarker"')::text AS t`,
  );
  if (!reg[0]?.t) return;
  await tx.$executeRawUnsafe(
    `INSERT INTO ${MARKER} (token, "resetAt") SELECT token, "resetAt" FROM public."_DbResetMarker" ON CONFLICT (token) DO NOTHING`,
  );
  await tx.$executeRawUnsafe(`DROP TABLE public."_DbResetMarker"`);
}

async function tokenConsumed(tx: PrismaClient, token: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ one: number }>>(
    `SELECT 1 AS one FROM ${MARKER} WHERE token = $1 LIMIT 1`,
    token,
  );
  return rows.length > 0;
}

// Perform the guarded reset against the given client. Always reconciles the legacy marker first (so a
// v1-broken DB heals even with no token), then decides. Returns the decision actually taken. Exported so
// the integration test can drive it against a throwaway Postgres and assert the wipe + the idempotency.
export async function hardReset(
  prisma: PrismaClient,
  token: string,
): Promise<{ reset: boolean; reason: ResetReason }> {
  return prisma.$transaction(
    async (tx) => {
      const t = tx as PrismaClient;
      await t.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${RESET_LOCK_KEY})`);
      await ensureMarkerHome(t);
      await reconcileLegacyMarker(t);

      const decision = decideReset(token, await tokenConsumed(t, token));
      if (!decision.reset) return decision;

      await t.$executeRawUnsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
      await t.$executeRawUnsafe(`DROP SCHEMA IF EXISTS pgboss CASCADE`);
      await t.$executeRawUnsafe(`CREATE SCHEMA public`);
      // Restore the conventional default grant on a freshly recreated public schema so the subsequent
      // migrate (and the least-privilege role grants in manual-rls.sql) apply cleanly.
      await t.$executeRawUnsafe(`GRANT ALL ON SCHEMA public TO public`);
      // Record the token in the dedicated schema (which survived the DROP), so this exact token cannot
      // wipe again on a later boot.
      await t.$executeRawUnsafe(`INSERT INTO ${MARKER} (token) VALUES ($1) ON CONFLICT (token) DO NOTHING`, token);
      return decision;
    },
    { timeout: 120_000 },
  );
}

async function main(): Promise<void> {
  const token = (process.env[ENV_TOKEN] ?? "").trim();
  if (!process.env["DATABASE_URL"]) {
    console.log(`[db:reset] DATABASE_URL not set; skipping.`);
    return;
  }
  const prisma = new PrismaClient();
  try {
    if (token.length === 0) {
      console.log(`[db:reset] ${ENV_TOKEN} not set; reconciling any legacy state (no wipe).`);
    } else {
      console.warn(`[db:reset] ${ENV_TOKEN} is set (token=${token}); evaluating hard reset...`);
    }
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
