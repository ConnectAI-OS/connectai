-- AlterTable: backfill any stray NULL to a per-handle key (matches the ingest fallback), then enforce NOT NULL
UPDATE "EpisodeParticipant" SET "personKey" = 'handle:' || "participantHandle" WHERE "personKey" IS NULL;
ALTER TABLE "EpisodeParticipant" ALTER COLUMN "personKey" SET NOT NULL;
-- Index the ranking's group key (who emails me most groups by personKey, filters isBulk)
CREATE INDEX IF NOT EXISTS "EpisodeParticipant_workspaceId_personKey_idx" ON "EpisodeParticipant" ("workspaceId", "personKey");
