-- AlterTable
ALTER TABLE "Chunk" ADD COLUMN     "accessCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "lastAccessedAt" TIMESTAMP(3),
ADD COLUMN     "purgedAt" TIMESTAMP(3),
ADD COLUMN     "rawText" TEXT;

-- AlterTable
ALTER TABLE "EntityEdge" ADD COLUMN     "lastReinforcedAt" TIMESTAMP(3),
ADD COLUMN     "weight" DOUBLE PRECISION NOT NULL DEFAULT 1;
