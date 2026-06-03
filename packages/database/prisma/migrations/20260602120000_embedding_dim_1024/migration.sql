-- D5 (M1): migrate the pinned embedding dimension from vector(1536) to vector(1024).
--
-- Rationale (M1-synthesis-pipeline.md step 1): no clean local Ollama model emits 1536
-- (mxbai-embed-large is 1024); the 1536 pin was explicitly "revisable pre-launch"; and 1024
-- unifies with TASK-4's DerivedEntity.resolutionEmbedding vector(1024). The single source of
-- truth for the dim is COBRAIN_EMBEDDING_DIM in packages/inference/src/models.ts; this column,
-- that constant, and the HNSW index dim must all agree.
--
-- This migration alters ONLY the column type. It must first DROP the HNSW index, because an
-- HNSW index built over vector(1536) cannot survive a type change to vector(1024). The HNSW
-- index is NOT recreated here: it lives in prisma/manual-indexes.sql (reasserted by db:migrate)
-- at the new dim, which also self-heals the spurious `DROP INDEX` that `migrate dev` re-emits.
-- Recreating HNSW in a Prisma migration would fight that self-heal pattern (see
-- migrations/20260602010000_ledger_chain_unique_backstop and packages/database/README.md).
--
-- The table is empty at MVP-0 (no embeddings written before M1), so the USING cast is a
-- formality; it is included so the migration is correct even if a stray row exists.

DROP INDEX IF EXISTS "embedding_vector_hnsw";

ALTER TABLE "Embedding"
  ALTER COLUMN "vector" TYPE vector(1024) USING "vector"::vector(1024);
