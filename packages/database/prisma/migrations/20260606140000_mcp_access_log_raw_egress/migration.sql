-- M4 MCP: per-read access log + the per-workspace raw-egress toggle. Additive.

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "mcpRawEgress" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "McpAccessLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsRedacted" JSONB NOT NULL,
    "returnedIds" JSONB NOT NULL,
    "rawEgress" BOOLEAN NOT NULL,
    "correlationId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpAccessLog_workspaceId_idx" ON "McpAccessLog"("workspaceId");

-- CreateIndex
CREATE INDEX "McpAccessLog_correlationId_idx" ON "McpAccessLog"("correlationId");
