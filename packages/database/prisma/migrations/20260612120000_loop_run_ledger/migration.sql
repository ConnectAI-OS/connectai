-- LoopRun / LoopRunStep: the LoopOrchestrator execution ledger (CON-27). Additive, NO-PII
-- orchestration tables (same class as ConnectionSyncClaim): durable observability + cross-retry
-- step resumability for the continuous loop. No FK to Workspace (orchestration tables are not
-- workspace-FK'd; isolation is the app-level ALS backstop, mirroring ConnectionSyncClaim). Not
-- reachable from any q_* query view, so no manual-rls.sql entry is required.

-- CreateTable
CREATE TABLE "LoopRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoopRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoopRunStep" (
    "id" TEXT NOT NULL,
    "loopRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "result" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "LoopRunStep_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoopRun_workspaceId_idx" ON "LoopRun"("workspaceId");

-- CreateIndex
CREATE INDEX "LoopRun_workspaceId_startedAt_idx" ON "LoopRun"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "LoopRunStep_workspaceId_idx" ON "LoopRunStep"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "LoopRunStep_loopRunId_name_key" ON "LoopRunStep"("loopRunId", "name");

-- AddForeignKey
ALTER TABLE "LoopRunStep" ADD CONSTRAINT "LoopRunStep_loopRunId_fkey" FOREIGN KEY ("loopRunId") REFERENCES "LoopRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
