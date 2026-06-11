// SDK-free helper: list the migration directory names SHIPPED in the image
// (the prisma/migrations/* folders, one per migration). The operator health
// probe (apps/api component-health) compares these against the migration_name
// rows actually applied in _prisma_migrations to detect not-yet-applied drift
// (a new migration file deployed in the image but never run = the most common
// migration-drift, which a row-count-only check is blind to).
//
// This module imports NO Prisma client and NO @ai-sdk graph: it is a leaf that
// reads the filesystem only, so the cheap health probe can call it without
// dragging a heavy module graph into the request path. It is exported via the
// "@connectai/database/migration-names.js" subpath for exactly that reason.
//
// The migrations dir is resolved RELATIVE TO THIS MODULE (import.meta.url), not
// process.cwd(), so it is correct regardless of where the service is launched
// from. src/migration-names.(ts|js) -> ../prisma/migrations.
//
// No em dashes (CLAUDE.md).

import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/** A Prisma migration lock file that sits alongside the migration dirs (not a migration). */
const MIGRATION_LOCK_FILE = "migration_lock.toml";

/**
 * Absolute path to the shipped prisma/migrations directory, resolved from this
 * module's own location so it is launch-cwd-independent.
 */
export function migrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "prisma", "migrations");
}

/**
 * The migration names shipped in the image (the directory names under
 * prisma/migrations), sorted. Excludes the migration_lock.toml file. Returns []
 * if the directory is absent (e.g. a build that did not include migrations);
 * the caller treats "no shipped migrations" as "nothing to compare", not a fault.
 */
export function listShippedMigrationNames(): string[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(migrationsDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && e.name !== MIGRATION_LOCK_FILE)
    .map((e) => e.name)
    .sort();
}
