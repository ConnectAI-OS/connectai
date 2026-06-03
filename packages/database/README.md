# @connectai/database

ConnectAI MVP-0 brain schema: Prisma + pgvector. Schema, migrations, generated client, and seed.

## Scripts

- `db:generate` - `prisma generate` (regenerate the client).
- `db:migrate` - `prisma migrate deploy` then reassert the manual pgvector / full-text / append-only objects idempotently (see below). Use this for CI, dev:stack, and the F1/F2 validation flows.
- `db:migrate:dev` - `prisma migrate dev` (authoring new migrations in development).
- `db:seed` - seed the database.

## Migrations and the pgvector / manual-index gotcha

Three database objects cannot be expressed in `schema.prisma` and are created via raw SQL in the init migration's MANUAL block (`prisma/migrations/20260601192432_init/migration.sql`):

1. `embedding_vector_hnsw` - the pgvector HNSW index on `Embedding."vector"` (cosine), the dense-retrieval path.
2. `chunk_derivedtext_fts` - the GIN full-text index on `to_tsvector('english', "derivedText")` (hybrid / keyword retrieval, ADR-6).
3. `action_ledger_append_only` - the SR-9 trigger (plus its `cobrain_action_ledger_append_only()` function) that makes `ActionLedgerEntry` append-only.

### The gotcha: `migrate dev` re-emits a DROP of the HNSW index

Because Prisma cannot model these objects, `prisma migrate diff` (which `prisma migrate dev` runs under the hood) sees the HNSW index as drift and **re-emits `DROP INDEX "embedding_vector_hnsw"`** at the top of every newly generated migration. If that line is committed, the next person who runs the migration silently drops the HNSW index and regresses dense retrieval.

**When authoring a new migration with `db:migrate:dev`, you MUST hand-remove the `DROP INDEX "embedding_vector_hnsw"` line (and any drop of the other manual objects) from the generated `migration.sql` before committing.** See the inline note already kept in `prisma/migrations/20260601230620_add_credential/migration.sql` for an example.

### The safety net: `db:migrate` reasserts the manual objects

`db:migrate` runs `prisma migrate deploy` and then applies `prisma/manual-indexes.sql` via `prisma db execute`. That SQL file is **idempotent** (`CREATE EXTENSION IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`), so even if a future migration slips through and drops the HNSW index, the next `db:migrate` recreates all three manual objects. `db:migrate:dev` is intentionally left as plain `prisma migrate dev` for migration authoring.

### Where the manual objects live

- Source of truth at creation time: the MANUAL block of `prisma/migrations/20260601192432_init/migration.sql`.
- Idempotent reassertion (must stay in sync with that block): `prisma/manual-indexes.sql`.
