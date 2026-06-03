-- M4 (proffered insights): additive, nullable only. No destructive change.
--   - EpisodeDirection enum + Episode.lastMessageDirection / messageCount: derived
--     thread-level metadata for the deterministic detectors (no raw subject/body/name).
--   - Insight.dedupeKey + the (workspaceId, dedupeKey) unique: the idempotency anchor
--     for the scheduled insight pass (NULLs do not collide, so legacy rows are unaffected).

-- CreateEnum
CREATE TYPE "EpisodeDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- AlterTable
ALTER TABLE "Episode" ADD COLUMN     "lastMessageDirection" "EpisodeDirection",
ADD COLUMN     "messageCount" INTEGER;

-- AlterTable
ALTER TABLE "Insight" ADD COLUMN     "dedupeKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Insight_workspaceId_dedupeKey_key" ON "Insight"("workspaceId", "dedupeKey");
