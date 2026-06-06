-- ============================================================================
-- MANUAL pgvector / full-text / append-only objects (Prisma cannot model these).
--
-- This file is the IDEMPOTENT (re-runnable) reassertion of the manual objects
-- first created in the init migration's MANUAL block
-- (prisma/migrations/20260601192432_init/migration.sql). It is applied by
-- `db:migrate` (prisma migrate deploy && prisma db execute --file this) so that
-- if any future migration drops the HNSW index (e.g. the spurious
-- `DROP INDEX "embedding_vector_hnsw"` that `migrate dev` re-emits), the next
-- `db:migrate` recreates it and dense retrieval does not silently regress.
--
-- KEEP IN SYNC with the init migration's MANUAL block. (engineering.md ADR-2,
-- ADR-6, SR-9; pgvector >= 0.8 for iterative index scans.)
-- ============================================================================

-- pgvector extension (idempotent).
CREATE EXTENSION IF NOT EXISTS "vector";

-- Dense-retrieval HNSW index over the 1024-dim embedding (cosine distance) (D5, M1).
-- DROP-then-CREATE (not CREATE IF NOT EXISTS): the D5 dim migration alters the column
-- from vector(1536) to vector(1024), and an HNSW index built over the old dim must be
-- recreated at the new dim. The DROP also self-heals the spurious `DROP INDEX
-- "embedding_vector_hnsw"` that `migrate dev` re-emits. Idempotent and re-runnable.
DROP INDEX IF EXISTS "embedding_vector_hnsw";
CREATE INDEX "embedding_vector_hnsw" ON "Embedding" USING hnsw ("vector" vector_cosine_ops);

-- S3 governed-raw: PARTIAL HNSW index over RAW vectors only. The dense recall leg
-- filters `WHERE "embeddingSource" = 'raw'`; on the full index that is a post-filter
-- over a graph containing derived vectors too (an over-scan, since recall walks raw
-- only). This partial index contains ONLY raw vectors, so the raw-only ANN query
-- traverses a graph with no derived nodes. The full index above is kept (harmless;
-- a future derived-vector ANN path would use it). Idempotent + re-runnable.
DROP INDEX IF EXISTS "embedding_vector_hnsw_raw";
CREATE INDEX "embedding_vector_hnsw_raw" ON "Embedding" USING hnsw ("vector" vector_cosine_ops)
  WHERE "embeddingSource" = 'raw';

-- Keyword / BM25-style full-text GIN index over derived chunk text (hybrid retrieval, ADR-6).
CREATE INDEX IF NOT EXISTS "chunk_derivedtext_fts" ON "Chunk" USING gin (to_tsvector('english', "derivedText"));

-- Governed-raw lexical recall (database rules section 2, full-text search over raw):
-- GIN FTS index over Chunk.rawText for exact-token recall (invoice numbers, SKUs,
-- error codes, names). coalesce keeps it total over the nullable rawText (S1 leaves it
-- null; S2 populates). The FTS expression here is the byte-exact one the recall layer's
-- lexical leg must match, or the planner silently seq-scans (S1 plan, section 5).
CREATE INDEX IF NOT EXISTS "Chunk_rawText_fts_idx" ON "Chunk" USING GIN (to_tsvector('english', coalesce("rawText", '')));

-- Bi-temporal invariant (M1, ADR-3 / TR-3): at most ONE OPEN valid-time interval per
-- (workspaceId, factKey). validTo IS NULL marks the open (currently-valid) row; the partial
-- unique index is the HARD backstop behind the interval-splitting supersession logic, so a
-- bug that tries to leave two open rows for one factKey becomes a DB error, not a silent fork.
-- Prisma cannot model a partial unique index, so it lives here (reasserted by db:migrate).
CREATE UNIQUE INDEX IF NOT EXISTS "brainfact_one_open_interval_per_key"
  ON "BrainFact" ("workspaceId", "factKey")
  WHERE "validTo" IS NULL;

-- Bi-temporal invariant for entities (M1): at most ONE CURRENT (non-superseded)
-- DerivedEntity row per (workspaceId, entityKey). supersededAt IS NULL marks the
-- current row; the partial unique index is the HARD backstop behind the
-- close-first append-and-supersede in brain-sinks.ts persistEntity, so a bug that
-- tries to leave two open rows for one entityKey becomes a DB error, not a silent
-- fork. Mirrors brainfact_one_open_interval_per_key. Prisma cannot model a partial
-- unique index, so it lives here (reasserted by db:migrate).
CREATE UNIQUE INDEX IF NOT EXISTS "derivedentity_one_current_per_key"
  ON "DerivedEntity" ("workspaceId", "entityKey")
  WHERE "supersededAt" IS NULL;

-- Procedural-store invariant (M10, AC-5 / AC-7 / SR-5): at most ONE CURRENT
-- ProceduralRecord row per (workspaceId, procedureKey). isCurrent = true marks the
-- current authoritative-or-draft version; the partial unique index is the HARD
-- backstop behind the close-first append-and-supersede in brain-sinks.ts
-- persistProcedural AND the AC-7 confirm/edit path, so a bug that tries to leave
-- two current rows for one procedureKey becomes a DB error, not a silent fork.
-- Mirrors brainfact_one_open_interval_per_key. Prisma cannot model a partial
-- unique index, so it lives here (reasserted by db:migrate).
CREATE UNIQUE INDEX IF NOT EXISTS "proceduralrecord_one_current_per_key"
  ON "ProceduralRecord" ("workspaceId", "procedureKey")
  WHERE "isCurrent" = true;

-- SR-9 append-only ledger guard. CREATE OR REPLACE the function, then drop and
-- recreate the trigger so this block is fully re-runnable.
CREATE OR REPLACE FUNCTION cobrain_action_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ActionLedgerEntry is append-only (SR-9): % not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS action_ledger_append_only ON "ActionLedgerEntry";
CREATE TRIGGER action_ledger_append_only
  BEFORE UPDATE OR DELETE ON "ActionLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION cobrain_action_ledger_append_only();

-- cc-3: ledger-chain uniqueness backstop (partial unique indexes; Prisma cannot
-- model a partial index, so these are reasserted here idempotently). The
-- per-workspace advisory lock in appendLedgerEntry is the primary fork
-- prevention; these make a fork a HARD DB error if the lock is ever bypassed.
-- KEEP IN SYNC with migrations/20260602010000_ledger_chain_unique_backstop.
CREATE UNIQUE INDEX IF NOT EXISTS "action_ledger_workspace_prevhash_unique"
  ON "ActionLedgerEntry" ("workspaceId", "prevHash")
  WHERE "prevHash" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "action_ledger_workspace_genesis_unique"
  ON "ActionLedgerEntry" ("workspaceId")
  WHERE "prevHash" IS NULL;
