// Shared throwaway-Postgres harness for the F7 ledger integration tests.
// Mirrors the apps/api integration pattern: start a pgvector container, set
// DATABASE_URL, apply migrations (which carry the action_ledger_append_only
// trigger), and build a factory Prisma client bound to that DB.

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";

export interface PgHarness {
  databaseUrl: string;
  containerName: string;
  port: number;
}

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(containerName: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${containerName} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error("Postgres did not become ready within 60s");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/**
 * Start a throwaway pgvector container, apply migrations, and return its
 * DATABASE_URL. The caller sets process.env.DATABASE_URL then dynamically
 * imports @connectai/database (so the client binds the test DB) or uses
 * createPrismaClient(url) directly.
 */
export async function startThrowawayPg(): Promise<PgHarness> {
  const suffix = randomUUID().slice(0, 8);
  const containerName = `connectai-f7-ledger-pg-${suffix}`;
  // A high, suffix-derived port so parallel files do not collide on 55438.
  const port = 55440 + (parseInt(suffix.slice(0, 4), 16) % 200);
  const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/connectai_f7_ledger?schema=public`;

  sh(
    `docker run --rm -d --name ${containerName} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_f7_ledger ` +
      `-p ${port}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres(containerName);

  // Apply migrations + reassert the manual objects (the append-only trigger).
  sh(
    `DATABASE_URL='${databaseUrl}' npx prisma migrate deploy --schema prisma/schema.prisma`,
  );
  sh(
    `DATABASE_URL='${databaseUrl}' npx prisma db execute --file prisma/manual-indexes.sql --schema prisma/schema.prisma`,
  );
  // The curated q_* query views (agent-data-access Stage 1b), applied right after the
  // manual indexes so any harness that uses this helper also gets the view surface.
  sh(
    `DATABASE_URL='${databaseUrl}' npx prisma db execute --file prisma/manual-views.sql --schema prisma/schema.prisma`,
  );
  // Defense-in-depth RLS + least-privilege read-only role (agent-data-access
  // Stage 1b'), applied right after the views so any harness using this helper
  // also gets base-table RLS and the connectai_query role.
  sh(
    `DATABASE_URL='${databaseUrl}' npx prisma db execute --file prisma/manual-rls.sql --schema prisma/schema.prisma`,
  );

  return { databaseUrl, containerName, port };
}

/**
 * Start a throwaway pgvector container WITHOUT applying any migrations (a virgin DB). Used by the
 * migrate-locked integration test (TASK-17), where the runner itself must do the migrating so the
 * test can prove two concurrent locked runs serialize the whole sequence on a fresh schema.
 */
export async function startBareThrowawayPg(): Promise<PgHarness> {
  const suffix = randomUUID().slice(0, 8);
  const containerName = `connectai-migratelock-pg-${suffix}`;
  // A high, suffix-derived port in a band that does not overlap startThrowawayPg's 55440..55639.
  const port = 55640 + (parseInt(suffix.slice(0, 4), 16) % 200);
  const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/connectai_migratelock?schema=public`;

  sh(
    `docker run --rm -d --name ${containerName} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_migratelock ` +
      `-p ${port}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres(containerName);
  return { databaseUrl, containerName, port };
}

export function stopThrowawayPg(harness: PgHarness | undefined): void {
  if (!harness) return;
  try {
    sh(`docker stop ${harness.containerName}`);
  } catch {
    /* ignore */
  }
}
