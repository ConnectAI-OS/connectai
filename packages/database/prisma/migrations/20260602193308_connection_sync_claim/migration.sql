-- CreateTable
CREATE TABLE "ConnectionSyncClaim" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "backfillCursor" TEXT,
    "replicaId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectionSyncClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConnectionSyncClaim_connectionId_key" ON "ConnectionSyncClaim"("connectionId");

-- CreateIndex
CREATE INDEX "ConnectionSyncClaim_workspaceId_idx" ON "ConnectionSyncClaim"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectionSyncClaim_id_workspaceId_key" ON "ConnectionSyncClaim"("id", "workspaceId");
