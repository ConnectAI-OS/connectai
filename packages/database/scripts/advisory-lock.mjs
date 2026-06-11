// Session-level Postgres advisory lock helper for the single-migration-runner (TASK-17).
//
// WHY a session-level advisory lock over the WHOLE db:migrate sequence: `prisma migrate deploy`
// takes its OWN advisory lock for its portion, but the three `prisma db execute` manual SQL files
// (manual-indexes.sql, manual-views.sql, manual-rls.sql) do NOT. Each runs as a separate process
// opening its own connection, so two api replicas booting concurrently can both reach the manual
// CREATE INDEX / CREATE VIEW step and race (duplicate-object errors, deadlocks). Wrapping the ENTIRE
// sequence in ONE session-level advisory lock held on a single long-lived connection serializes the
// whole step: replica B blocks at pg_advisory_lock until replica A finishes and unlocks.
//
// MIGRATION_LOCK_KEY: a fixed 64-bit (bigint) advisory-lock key, documented and namespaced to this
// repo's migration step. The digits read as 4=database / 27=migrate / 2026=year, an arbitrary but
// stable constant chosen to be memorable and unlikely to collide with Prisma's own derived lock key
// (Prisma hashes its migration-lock name; it does not use this literal). pg advisory keys are signed
// 64-bit; this value is well within int8 range.
export const MIGRATION_LOCK_KEY = 4272026n;

/**
 * Acquire a session-level advisory lock on `client`, run `fn`, and release the lock in a finally so
 * it is freed on success AND on error. The lock is session-scoped (pg_advisory_lock, not the _xact_
 * variant) so it spans the multiple child processes that `fn` may spawn while it is held on this
 * one connection. `client` is any object exposing `query(sql)` (a pg Client).
 *
 * Returns whatever `fn` returns. Re-throws `fn`'s error after releasing the lock.
 */
export async function withAdvisoryLock(client, fn) {
  await client.query(`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`);
  try {
    return await fn();
  } finally {
    // Best-effort unlock. If the unlock itself fails (e.g. the connection dropped), the lock is
    // released when the session ends anyway (session-level locks die with the connection), so we do
    // not let an unlock error mask the real outcome.
    try {
      await client.query(`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`);
    } catch {
      /* session-level lock is freed on disconnect regardless */
    }
  }
}
