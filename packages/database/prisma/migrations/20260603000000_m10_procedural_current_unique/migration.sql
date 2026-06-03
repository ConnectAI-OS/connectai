-- M10 (AC-5 / AC-7 / SR-5): defense-in-depth DB uniqueness behind the close-first
-- append-and-supersede in brain-sinks.ts persistProcedural AND the AC-7
-- confirm/edit path. The application logic already closes the prior current row
-- BEFORE inserting the new one (so at most one isCurrent row per procedureKey),
-- but this PARTIAL UNIQUE index is the HARD backstop: if a code path ever tried to
-- leave two current rows for one (workspaceId, procedureKey), it becomes a DB
-- error instead of a silent fork (which lookup_policy would then have to
-- disambiguate). Mirrors brainfact_one_open_interval_per_key.
--
-- Partial indexes with a WHERE clause cannot be modeled in schema.prisma, so this
-- lives in raw SQL and is mirrored idempotently into prisma/manual-indexes.sql so
-- a future db:migrate reasserts it.
CREATE UNIQUE INDEX IF NOT EXISTS "proceduralrecord_one_current_per_key"
  ON "ProceduralRecord" ("workspaceId", "procedureKey")
  WHERE "isCurrent" = true;
