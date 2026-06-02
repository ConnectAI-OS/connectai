-- cc-3: defense-in-depth DB uniqueness behind the per-workspace advisory lock.
--
-- The append-under-advisory-lock writer (appendLedgerEntry) already serializes
-- read-head + append per workspace, so a forked chain cannot happen on the
-- happy path. These two PARTIAL UNIQUE indexes are a BACKSTOP: if the lock were
-- ever bypassed (a raw insert, a future code path that forgets the lock), a fork
-- becomes a HARD DB error instead of a silently divergent chain.
--
--   1. At most one row per (workspaceId, prevHash) for non-genesis rows: two
--      rows chaining off the same prevHash (a fork) collide.
--   2. At most one genesis row per workspace (prevHash IS NULL): two genesis
--      rows (the no-lock fork signature) collide.
--
-- These are partial indexes with WHERE clauses, which Prisma cannot model in
-- schema.prisma, so they live here in raw SQL (like the HNSW / FTS / append-only
-- objects) and are mirrored idempotently into prisma/manual-indexes.sql so a
-- future db:migrate reasserts them.
--
-- NOTE (manual-object gotcha, see packages/database/README.md): `migrate dev`
-- re-emits a spurious `DROP INDEX "embedding_vector_hnsw"` (Prisma cannot model
-- the pgvector HNSW index and sees it as drift). That line has been HAND-REMOVED
-- from this migration: dropping it would delete the pgvector similarity index and
-- regress dense retrieval. The HNSW index is intentionally NOT in schema.prisma.

-- Fork backstop: at most one non-genesis row per (workspaceId, prevHash).
CREATE UNIQUE INDEX IF NOT EXISTS "action_ledger_workspace_prevhash_unique"
  ON "ActionLedgerEntry" ("workspaceId", "prevHash")
  WHERE "prevHash" IS NOT NULL;

-- Genesis guard: at most one genesis row (prevHash IS NULL) per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS "action_ledger_workspace_genesis_unique"
  ON "ActionLedgerEntry" ("workspaceId")
  WHERE "prevHash" IS NULL;
