-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('OWNER', 'MEMBER', 'VIEWER');

-- CreateEnum
CREATE TYPE "ConnectorMechanism" AS ENUM ('API', 'BROWSER');

-- CreateEnum
CREATE TYPE "TosRisk" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('NOT_CONNECTED', 'PENDING', 'READY', 'ACTION_REQUIRED');

-- CreateEnum
CREATE TYPE "ConnectionSessionKind" AS ENUM ('OAUTH_TOKEN', 'BROWSER_STORAGE_STATE');

-- CreateEnum
CREATE TYPE "EpisodeKind" AS ENUM ('EMAIL_THREAD', 'CHAT_THREAD', 'MEETING_TRANSCRIPT', 'CALENDAR_EVENT', 'DOCUMENT');

-- CreateEnum
CREATE TYPE "CoverageState" AS ENUM ('RECENT_WINDOW', 'BACKFILLED');

-- CreateEnum
CREATE TYPE "DerivedEntityKind" AS ENUM ('PERSON', 'CUSTOMER', 'LEAD', 'INVOICE', 'PROJECT', 'OTHER');

-- CreateEnum
CREATE TYPE "BrainFactKind" AS ENUM ('VOICE', 'POLICY', 'PREFERENCE', 'DECISION', 'PATTERN', 'CONTEXT');

-- CreateEnum
CREATE TYPE "BrainStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SummaryGranularity" AS ENUM ('EPISODE', 'ENTITY', 'CLUSTER');

-- CreateEnum
CREATE TYPE "ProposedActionState" AS ENUM ('PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXECUTED');

-- CreateEnum
CREATE TYPE "ActionOutcome" AS ENUM ('SUCCESS', 'FAILED', 'PARTIAL');

-- CreateEnum
CREATE TYPE "LearningDecision" AS ENUM ('APPROVED', 'EDITED', 'REJECTED');

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenBudget" INTEGER,
    "dailySynthesisBudget" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "authSubjectId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'OWNER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectorType" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mechanism" "ConnectorMechanism" NOT NULL,
    "capabilities" JSONB NOT NULL,
    "tosRisk" "TosRisk" NOT NULL,
    "displayName" TEXT NOT NULL,

    CONSTRAINT "ConnectorType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Connection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectorTypeId" TEXT NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'NOT_CONNECTED',
    "activeSessionId" TEXT,
    "lastHealthCheckAt" TIMESTAMP(3),
    "lastSyncAt" TIMESTAMP(3),
    "coverageWindowStart" TIMESTAMP(3),
    "syncCursor" JSONB,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectionSession" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "vaultKey" TEXT NOT NULL,
    "kind" "ConnectionSessionKind" NOT NULL,
    "scopes" JSONB,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectionSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Episode" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "kind" "EpisodeKind" NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "participantsHash" JSONB,
    "breadcrumb" JSONB NOT NULL,
    "rawRef" TEXT,
    "synthesizedAt" TIMESTAMP(3),
    "coverageState" "CoverageState" NOT NULL DEFAULT 'RECENT_WINDOW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Episode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EpisodeRaw" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "objectRef" TEXT NOT NULL,
    "ttlExpiresAt" TIMESTAMP(3) NOT NULL,
    "synthesizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EpisodeRaw_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Chunk" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "episodeId" TEXT NOT NULL,
    "derivedText" TEXT NOT NULL,
    "breadcrumb" JSONB NOT NULL,
    "tokenCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Chunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Embedding" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "chunkId" TEXT NOT NULL,
    "vector" vector(1536) NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Embedding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DerivedEntity" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "entityKey" TEXT NOT NULL,
    "kind" "DerivedEntityKind" NOT NULL,
    "attributes" JSONB NOT NULL,
    "status" "BrainStatus" NOT NULL DEFAULT 'APPROVED',
    "supersedesId" TEXT,
    "supersededAt" TIMESTAMP(3),
    "breadcrumb" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DerivedEntity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrainFact" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "factKey" TEXT NOT NULL,
    "kind" "BrainFactKind" NOT NULL,
    "statement" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiredAt" TIMESTAMP(3),
    "status" "BrainStatus" NOT NULL DEFAULT 'APPROVED',
    "derivedEntityId" TEXT,
    "episodeId" TEXT,
    "supersedesId" TEXT,
    "breadcrumb" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrainFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProceduralRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "procedureKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "status" "BrainStatus" NOT NULL DEFAULT 'APPROVED',
    "validFrom" TIMESTAMP(3) NOT NULL,
    "validTo" TIMESTAMP(3),
    "supersedesId" TEXT,
    "supersededAt" TIMESTAMP(3),
    "breadcrumb" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProceduralRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Summary" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "granularity" "SummaryGranularity" NOT NULL,
    "episodeId" TEXT,
    "derivedEntityId" TEXT,
    "clusterKey" TEXT,
    "summaryText" TEXT NOT NULL,
    "breadcrumbs" JSONB NOT NULL,
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Summary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Insight" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "observation" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "insightType" TEXT NOT NULL,
    "relatedEntityId" TEXT,
    "citationSummaryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Insight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProposedAction" (
    "id" TEXT NOT NULL,
    "insightId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "draftPayload" JSONB NOT NULL,
    "state" "ProposedActionState" NOT NULL DEFAULT 'PENDING',
    "editedPayload" JSONB,
    "approvedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "actionLedgerEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProposedAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActionLedgerEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "proposedActionId" TEXT,
    "approvedByUserId" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "inputSummary" JSONB NOT NULL,
    "bodySnapshot" TEXT,
    "outcome" "ActionOutcome" NOT NULL,
    "outcomeDetail" JSONB,
    "screenshotRef" TEXT,
    "prevHash" TEXT,
    "integrityHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActionLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningSignal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "insightId" TEXT NOT NULL,
    "proposedActionId" TEXT NOT NULL,
    "decidedByUserId" TEXT NOT NULL,
    "decision" "LearningDecision" NOT NULL,
    "editDiff" JSONB,
    "actionLedgerEntryId" TEXT,
    "connectionGapSignal" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EntityEdge" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fromEntityId" TEXT NOT NULL,
    "toEntityId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntityEdge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_authSubjectId_key" ON "User"("authSubjectId");

-- CreateIndex
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorType_key_key" ON "ConnectorType"("key");

-- CreateIndex
CREATE UNIQUE INDEX "Connection_activeSessionId_key" ON "Connection"("activeSessionId");

-- CreateIndex
CREATE INDEX "Connection_workspaceId_idx" ON "Connection"("workspaceId");

-- CreateIndex
CREATE INDEX "Connection_connectorTypeId_idx" ON "Connection"("connectorTypeId");

-- CreateIndex
CREATE INDEX "ConnectionSession_connectionId_idx" ON "ConnectionSession"("connectionId");

-- CreateIndex
CREATE INDEX "Episode_workspaceId_idx" ON "Episode"("workspaceId");

-- CreateIndex
CREATE INDEX "Episode_connectionId_idx" ON "Episode"("connectionId");

-- CreateIndex
CREATE INDEX "Episode_workspaceId_provider_externalId_idx" ON "Episode"("workspaceId", "provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeRaw_episodeId_key" ON "EpisodeRaw"("episodeId");

-- CreateIndex
CREATE INDEX "EpisodeRaw_workspaceId_idx" ON "EpisodeRaw"("workspaceId");

-- CreateIndex
CREATE INDEX "EpisodeRaw_ttlExpiresAt_idx" ON "EpisodeRaw"("ttlExpiresAt");

-- CreateIndex
CREATE INDEX "Chunk_workspaceId_idx" ON "Chunk"("workspaceId");

-- CreateIndex
CREATE INDEX "Chunk_episodeId_idx" ON "Chunk"("episodeId");

-- CreateIndex
CREATE UNIQUE INDEX "Embedding_chunkId_key" ON "Embedding"("chunkId");

-- CreateIndex
CREATE INDEX "Embedding_workspaceId_idx" ON "Embedding"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "DerivedEntity_supersedesId_key" ON "DerivedEntity"("supersedesId");

-- CreateIndex
CREATE INDEX "DerivedEntity_workspaceId_idx" ON "DerivedEntity"("workspaceId");

-- CreateIndex
CREATE INDEX "DerivedEntity_workspaceId_entityKey_idx" ON "DerivedEntity"("workspaceId", "entityKey");

-- CreateIndex
CREATE UNIQUE INDEX "BrainFact_supersedesId_key" ON "BrainFact"("supersedesId");

-- CreateIndex
CREATE INDEX "BrainFact_workspaceId_idx" ON "BrainFact"("workspaceId");

-- CreateIndex
CREATE INDEX "BrainFact_workspaceId_factKey_idx" ON "BrainFact"("workspaceId", "factKey");

-- CreateIndex
CREATE INDEX "BrainFact_derivedEntityId_idx" ON "BrainFact"("derivedEntityId");

-- CreateIndex
CREATE INDEX "BrainFact_episodeId_idx" ON "BrainFact"("episodeId");

-- CreateIndex
CREATE UNIQUE INDEX "ProceduralRecord_supersedesId_key" ON "ProceduralRecord"("supersedesId");

-- CreateIndex
CREATE INDEX "ProceduralRecord_workspaceId_idx" ON "ProceduralRecord"("workspaceId");

-- CreateIndex
CREATE INDEX "ProceduralRecord_workspaceId_procedureKey_idx" ON "ProceduralRecord"("workspaceId", "procedureKey");

-- CreateIndex
CREATE INDEX "Summary_workspaceId_idx" ON "Summary"("workspaceId");

-- CreateIndex
CREATE INDEX "Summary_episodeId_idx" ON "Summary"("episodeId");

-- CreateIndex
CREATE INDEX "Summary_derivedEntityId_idx" ON "Summary"("derivedEntityId");

-- CreateIndex
CREATE INDEX "Insight_workspaceId_idx" ON "Insight"("workspaceId");

-- CreateIndex
CREATE INDEX "Insight_relatedEntityId_idx" ON "Insight"("relatedEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "ProposedAction_insightId_key" ON "ProposedAction"("insightId");

-- CreateIndex
CREATE UNIQUE INDEX "ProposedAction_actionLedgerEntryId_key" ON "ProposedAction"("actionLedgerEntryId");

-- CreateIndex
CREATE INDEX "ProposedAction_workspaceId_idx" ON "ProposedAction"("workspaceId");

-- CreateIndex
CREATE INDEX "ProposedAction_connectionId_idx" ON "ProposedAction"("connectionId");

-- CreateIndex
CREATE INDEX "ActionLedgerEntry_workspaceId_idx" ON "ActionLedgerEntry"("workspaceId");

-- CreateIndex
CREATE INDEX "ActionLedgerEntry_connectionId_idx" ON "ActionLedgerEntry"("connectionId");

-- CreateIndex
CREATE INDEX "ActionLedgerEntry_proposedActionId_idx" ON "ActionLedgerEntry"("proposedActionId");

-- CreateIndex
CREATE INDEX "LearningSignal_workspaceId_idx" ON "LearningSignal"("workspaceId");

-- CreateIndex
CREATE INDEX "LearningSignal_insightId_idx" ON "LearningSignal"("insightId");

-- CreateIndex
CREATE INDEX "LearningSignal_proposedActionId_idx" ON "LearningSignal"("proposedActionId");

-- CreateIndex
CREATE INDEX "EntityEdge_workspaceId_idx" ON "EntityEdge"("workspaceId");

-- CreateIndex
CREATE INDEX "EntityEdge_fromEntityId_idx" ON "EntityEdge"("fromEntityId");

-- CreateIndex
CREATE INDEX "EntityEdge_toEntityId_idx" ON "EntityEdge"("toEntityId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_connectorTypeId_fkey" FOREIGN KEY ("connectorTypeId") REFERENCES "ConnectorType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_activeSessionId_fkey" FOREIGN KEY ("activeSessionId") REFERENCES "ConnectionSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectionSession" ADD CONSTRAINT "ConnectionSession_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Episode" ADD CONSTRAINT "Episode_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Episode" ADD CONSTRAINT "Episode_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeRaw" ADD CONSTRAINT "EpisodeRaw_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeRaw" ADD CONSTRAINT "EpisodeRaw_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chunk" ADD CONSTRAINT "Chunk_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chunk" ADD CONSTRAINT "Chunk_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Embedding" ADD CONSTRAINT "Embedding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Embedding" ADD CONSTRAINT "Embedding_chunkId_fkey" FOREIGN KEY ("chunkId") REFERENCES "Chunk"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedEntity" ADD CONSTRAINT "DerivedEntity_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DerivedEntity" ADD CONSTRAINT "DerivedEntity_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "DerivedEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrainFact" ADD CONSTRAINT "BrainFact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrainFact" ADD CONSTRAINT "BrainFact_derivedEntityId_fkey" FOREIGN KEY ("derivedEntityId") REFERENCES "DerivedEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrainFact" ADD CONSTRAINT "BrainFact_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrainFact" ADD CONSTRAINT "BrainFact_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "BrainFact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProceduralRecord" ADD CONSTRAINT "ProceduralRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProceduralRecord" ADD CONSTRAINT "ProceduralRecord_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "ProceduralRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Summary" ADD CONSTRAINT "Summary_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Summary" ADD CONSTRAINT "Summary_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Summary" ADD CONSTRAINT "Summary_derivedEntityId_fkey" FOREIGN KEY ("derivedEntityId") REFERENCES "DerivedEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Insight" ADD CONSTRAINT "Insight_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Insight" ADD CONSTRAINT "Insight_relatedEntityId_fkey" FOREIGN KEY ("relatedEntityId") REFERENCES "DerivedEntity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Insight" ADD CONSTRAINT "Insight_citationSummaryId_fkey" FOREIGN KEY ("citationSummaryId") REFERENCES "Summary"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProposedAction" ADD CONSTRAINT "ProposedAction_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProposedAction" ADD CONSTRAINT "ProposedAction_insightId_fkey" FOREIGN KEY ("insightId") REFERENCES "Insight"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProposedAction" ADD CONSTRAINT "ProposedAction_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProposedAction" ADD CONSTRAINT "ProposedAction_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProposedAction" ADD CONSTRAINT "ProposedAction_actionLedgerEntryId_fkey" FOREIGN KEY ("actionLedgerEntryId") REFERENCES "ActionLedgerEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActionLedgerEntry" ADD CONSTRAINT "ActionLedgerEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActionLedgerEntry" ADD CONSTRAINT "ActionLedgerEntry_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActionLedgerEntry" ADD CONSTRAINT "ActionLedgerEntry_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActionLedgerEntry" ADD CONSTRAINT "ActionLedgerEntry_proposedActionId_fkey" FOREIGN KEY ("proposedActionId") REFERENCES "ProposedAction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningSignal" ADD CONSTRAINT "LearningSignal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningSignal" ADD CONSTRAINT "LearningSignal_insightId_fkey" FOREIGN KEY ("insightId") REFERENCES "Insight"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningSignal" ADD CONSTRAINT "LearningSignal_proposedActionId_fkey" FOREIGN KEY ("proposedActionId") REFERENCES "ProposedAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningSignal" ADD CONSTRAINT "LearningSignal_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningSignal" ADD CONSTRAINT "LearningSignal_actionLedgerEntryId_fkey" FOREIGN KEY ("actionLedgerEntryId") REFERENCES "ActionLedgerEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntityEdge" ADD CONSTRAINT "EntityEdge_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntityEdge" ADD CONSTRAINT "EntityEdge_fromEntityId_fkey" FOREIGN KEY ("fromEntityId") REFERENCES "DerivedEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntityEdge" ADD CONSTRAINT "EntityEdge_toEntityId_fkey" FOREIGN KEY ("toEntityId") REFERENCES "DerivedEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ============================================================================
-- MANUAL: Prisma cannot express these; preserve across any --create-only regeneration.
-- HNSW vector index, chunk full-text GIN index, and the SR-9 append-only ledger guard.
-- The Embedding workspaceId btree is Prisma-managed (Embedding_workspaceId_idx) and is
-- NOT duplicated here. (engineering.md ADR-2, ADR-6, SR-9; pgvector >= 0.8 for iterative
-- index scans.)
-- ============================================================================

-- Dense-retrieval HNSW index over the embedding (cosine distance). The column dim is later
-- migrated 1536 -> 1024 by migrations/20260602120000_embedding_dim_1024 (D5, M1), which drops
-- this index before the ALTER; the live re-assertion at the new dim is in
-- prisma/manual-indexes.sql.
--
-- NOTE (FIX-11): the partial UNIQUE indexes that enforce the bi-temporal "one open
-- row per key" invariant (brainfact_one_open_interval_per_key, and
-- derivedentity_one_current_per_key) live ONLY in prisma/manual-indexes.sql (the
-- runtime source of truth reasserted by db:migrate), NOT here and NOT in any Prisma
-- migration. Prisma cannot model a partial index, and baking one into a generated
-- migration re-introduces the spurious-DROP churn (migrate dev re-emits a DROP). Do
-- NOT add those partial unique indexes to a Prisma migration: add/maintain them in
-- manual-indexes.sql.
CREATE INDEX "embedding_vector_hnsw" ON "Embedding" USING hnsw ("vector" vector_cosine_ops);

-- Keyword / BM25-style full-text GIN index over derived chunk text (hybrid retrieval, ADR-6).
CREATE INDEX "chunk_derivedtext_fts" ON "Chunk" USING gin (to_tsvector('english', "derivedText"));

-- MANUAL (preserve across --create-only regeneration): SR-9 append-only ledger guard
CREATE OR REPLACE FUNCTION cobrain_action_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ActionLedgerEntry is append-only (SR-9): % not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER action_ledger_append_only
  BEFORE UPDATE OR DELETE ON "ActionLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION cobrain_action_ledger_append_only();
