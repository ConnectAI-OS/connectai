// Integration: the single migration runner (TASK-17) serializes the WHOLE db:migrate sequence
// behind one session-level advisory lock. Against a VIRGIN throwaway pgvector (no migrations
// pre-applied), two `db:migrate:locked` invocations run CONCURRENTLY. Without the whole-sequence
// lock, the unprotected manual `prisma db execute` files (CREATE INDEX / VIEW / RLS) race and one
// process errors (duplicate object / deadlock). With it, the two runs serialize: both exit 0 and
// the schema is correct (a known table from migrate deploy AND a manual index from manual-indexes
// both exist). This proves the serialization guarantee end to end.
//
// No vault / app code is touched; this exercises only the runner + Postgres.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import pg from "pg";
import {
  startBareThrowawayPg,
  stopThrowawayPg,
  type PgHarness,
} from "./helpers/pg.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, ".."); // packages/database

let harness: PgHarness | undefined;

beforeAll(async () => {
  harness = await startBareThrowawayPg();
});

afterAll(() => {
  stopThrowawayPg(harness);
});

// Run `db:migrate:locked` in its own process with the test DB URL; resolve { code, stderr }.
function runLockedMigrate(databaseUrl: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn("node", ["scripts/migrate-locked.mjs"], {
      cwd: pkgDir,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.stdout.on("data", () => {
      /* drain so the buffer never blocks */
    });
    child.on("close", (code) => resolvePromise({ code, stderr }));
  });
}

describe("db:migrate:locked (TASK-17 single migration runner)", () => {
  it("two concurrent locked runs serialize: both succeed, schema is correct", async () => {
    const url = harness!.databaseUrl;

    // Launch BOTH runners at once (the worst case: both reach the unprotected manual SQL together).
    const [a, b] = await Promise.all([runLockedMigrate(url), runLockedMigrate(url)]);

    expect(a.code, `runner A stderr:\n${a.stderr}`).toBe(0);
    expect(b.code, `runner B stderr:\n${b.stderr}`).toBe(0);

    // Schema is correct: a base table from migrate deploy AND a manual index from manual-indexes
    // both exist exactly once (no duplicate-index error left half-applied state behind).
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const tbl = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='Workspace'`,
      );
      expect(tbl.rowCount).toBe(1);

      // test-1: assert a SPECIFIC manual object created by manual-indexes.sql exists, not merely
      // count(indexes)>0 (which `prisma migrate deploy` alone already satisfies via its own indexes
      // and so would NOT prove the unprotected manual SQL step ran under the lock). The HNSW index
      // `embedding_vector_hnsw` is created ONLY by manual-indexes.sql (Prisma cannot model an HNSW
      // index), so its presence proves the manual `prisma db execute` leg ran to completion under the
      // whole-sequence advisory lock without racing.
      const idx = await client.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='embedding_vector_hnsw'`,
      );
      expect(idx.rowCount, "manual-indexes.sql HNSW index did not land").toBe(1);

      // And a manual VIEW from manual-views.sql (the q_* curated query surface; Prisma cannot model a
      // view), proving that leg of the manual sequence ran too.
      const view = await client.query(
        `SELECT 1 FROM information_schema.views WHERE table_schema='public' AND table_name='q_episodes'`,
      );
      expect(view.rowCount, "manual-views.sql q_episodes view did not land").toBe(1);
    } finally {
      await client.end();
    }
  }, 180_000);
});
