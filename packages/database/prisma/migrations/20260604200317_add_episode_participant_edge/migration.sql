-- CreateEnum
CREATE TYPE "EpisodeParticipantRole" AS ENUM ('ORIGINATOR', 'RECIPIENT', 'PARTICIPANT', 'MENTIONED', 'REACTOR');

-- CreateTable
CREATE TABLE "EpisodeParticipant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "participantHandle" TEXT NOT NULL,
    "participantEntityId" TEXT,
    "role" "EpisodeParticipantRole" NOT NULL,
    "isOwnerSide" BOOLEAN NOT NULL DEFAULT false,
    "rawRoleTag" TEXT,
    "provider" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EpisodeParticipant_workspaceId_idx" ON "EpisodeParticipant"("workspaceId");

-- CreateIndex
CREATE INDEX "EpisodeParticipant_workspaceId_role_participantHandle_idx" ON "EpisodeParticipant"("workspaceId", "role", "participantHandle");

-- CreateIndex
CREATE INDEX "EpisodeParticipant_episodeId_idx" ON "EpisodeParticipant"("episodeId");

-- AddForeignKey
ALTER TABLE "EpisodeParticipant" ADD CONSTRAINT "EpisodeParticipant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeParticipant" ADD CONSTRAINT "EpisodeParticipant_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeParticipant" ADD CONSTRAINT "EpisodeParticipant_participantEntityId_fkey" FOREIGN KEY ("participantEntityId") REFERENCES "DerivedEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;
