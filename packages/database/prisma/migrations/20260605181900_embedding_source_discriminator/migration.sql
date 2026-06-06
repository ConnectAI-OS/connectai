-- GOVERNED-RAW (.claude/rules/database.md section 2): add the embedding-source discriminator so raw
-- and derived vectors sharing the one HNSW index are distinguishable. Additive + safe: a new column
-- with a constant default ('derived'), so pre-existing rows read as derived and no backfill is needed.
-- S3 retrieval filters `WHERE "embeddingSource" = 'raw'`; this migration only makes the column exist.
ALTER TABLE "Embedding" ADD COLUMN "embeddingSource" TEXT NOT NULL DEFAULT 'derived';
