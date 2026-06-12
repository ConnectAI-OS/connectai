#!/usr/bin/env node
// Single migration runner (TASK-17). Serializes the ENTIRE db:migrate sequence (prisma migrate
// deploy + the three manual `prisma db execute` SQL files) behind ONE session-level Postgres
// advisory lock, so multiple api replicas booting concurrently run the whole step one at a time
// rather than racing on the unprotected manual CREATE INDEX / VIEW / RLS statements.
//
// HOW: open ONE long-lived pg connection, take pg_advisory_lock(MIGRATION_LOCK_KEY) on it, then
// shell out to the EXISTING `db:migrate` npm script (so the actual commands stay single-sourced in
// package.json), then release the lock and close. The lock is held on this runner's own connection
// for the whole sequence; the child `prisma` processes open their own connections but cannot proceed
// past the lock because a concurrent runner blocks at pg_advisory_lock until this one unlocks.
//
// On error: the lock is released in a finally (and a session-level lock is freed on disconnect
// anyway), and the process exits non-zero so the Docker CMD chain (`db:migrate:locked && ...`) stops
// before the app starts on a half-migrated schema.

import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import pg from "pg";
import { MIGRATION_LOCK_KEY, withAdvisoryLock } from "./advisory-lock.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The database package root (one level up from scripts/), so the child npm command runs with the
// same cwd as a plain `npm run db:migrate -w @connectai/database` would.
const pkgDir = resolve(here, "..");

function runDbMigrate() {
  // Reuse the existing db:migrate script verbatim (migrate deploy + the three manual SQL files).
  // Inherit stdio so prisma's output streams to the container logs unchanged.
  execSync("npm run db:migrate", { cwd: pkgDir, stdio: "inherit" });
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("migrate-locked: DATABASE_URL is not set");
    process.exit(1);
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await withAdvisoryLock(client, async () => {
      runDbMigrate();
    });
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("migrate-locked: migration failed:", err?.message ?? err);
  process.exit(1);
});
