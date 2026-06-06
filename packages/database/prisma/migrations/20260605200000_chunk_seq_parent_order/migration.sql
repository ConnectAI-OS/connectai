-- PARENT RETRIEVAL (S7, .claude/rules/database.md section 2): add a 0-based per-episode chunk
-- order so recall can reassemble a matched chunk's PARENT episode in document order ("search
-- small, answer big"). Additive + safe: a new column with a constant default (0), so pre-existing
-- rows read as seq 0 and no backfill is needed; the ingest path stamps the real seq from the shared
-- windower (RawChunkRef.seq). The composite index serves the ordered parent fetch
-- (WHERE "episodeId" = ... ORDER BY "seq").
ALTER TABLE "Chunk" ADD COLUMN "seq" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "Chunk_episodeId_seq_idx" ON "Chunk"("episodeId", "seq");
