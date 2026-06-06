# S1 verification plan (written BEFORE implementing)

> specToProvenPR stage S1 (storage + schema). Additive only: no raw is written yet (that is S2),
> so this stage cannot break existing behavior. No em dashes.

## Scope (additive, safe, independently shippable)

1. Schema (`packages/database/prisma/schema.prisma`), all ADDITIVE:
   - `Chunk`: add `rawText String?` (nullable; S2 populates), `expiresAt DateTime?`,
     `purgedAt DateTime?`, `lastAccessedAt DateTime?`, `accessCount Int @default(0)`.
   - `EntityEdge`: add `weight Float @default(1)`, `lastReinforcedAt DateTime?`.
   - Do NOT change `derivedText` nullability, do NOT remove `EpisodeRaw` (both deferred to S2 when
     raw is actually written; removing them now would break current ingest).
2. Migration via `npm run db:migrate` + `manual-indexes.sql`: add a GIN FTS index over
   `Chunk.rawText` (`to_tsvector('english', coalesce("rawText",''))`). HNSW unchanged.
3. Posture doc/comment cleanup (the section-ref drift from the governed-raw rewrite):
   - `CLAUDE.md` conventions: the "default to derived-durable, raw-ephemeral" line is now wrong;
     update to governed-raw, citing `.claude/rules/database.md`.
   - Code comments citing "database rules section 2/3" under the OLD numbering
     (`connectors-core/src/types.ts`, `schema.prisma` EpisodeParticipant block, `durable-write-assertion.ts`,
     `connections/src/connectors/privacy.ts`): repoint to the governed-raw section numbers. Comments
     only, no behavior change.

NOT in S1: rawText population, embedRaw, the connector seam, the gate/lint rework, EpisodeRaw
removal, encryption-at-rest (tracked as the S2 precondition), the recall layer.

## Observable proof (what I will do in the running app + the signal)

- **Migration applies clean** on a fresh pgvector container: `npm run db:migrate` exits 0; `\d "Chunk"`
  shows the 5 new columns, `\d "EntityEdge"` shows `weight`/`lastReinforcedAt`, `\di` shows the new
  GIN index.
- **FTS index is actually used** (not a silent seq scan): `EXPLAIN` of a `to_tsvector('english',
  coalesce("rawText",'')) @@ plainto_tsquery(...)` query shows a Bitmap Index Scan on the new GIN
  index, on a table seeded with > 1 row.
- **Additive = no regression:** the full monorepo suite stays green (api, web, connections, db,
  tool-bus, loop-svc), and the founder-loop e2e (`mock-loop-e2e.ts`) stays green, proving the
  nullable columns + new edge fields did not disturb ingest/query/insight.
- **New fields are writable:** a focused integration test inserts a `Chunk` with `rawText` +
  retention + ACT-R counters and an `EntityEdge` with `weight`/`lastReinforcedAt`, reads them back,
  and asserts tenancy scoping holds.
- **Independent cross-check:** a hand-written `psql` query against the throwaway container confirms
  the column types + index definition match the migration (not just Prisma's view of them).

## Gate to advance to S2

All three: proof above observed in a running DB + `/review` returns zero at every severity + full
suite/CI green. Then open the S1 PR and STOP for human merge.
