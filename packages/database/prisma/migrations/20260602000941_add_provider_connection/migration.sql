-- CreateEnum
CREATE TYPE "ExternalProvider" AS ENUM ('GMAIL', 'GOOGLE_CALENDAR');

-- CreateEnum
CREATE TYPE "ProviderAccountKind" AS ENUM ('GMAIL_MAILBOX', 'GOOGLE_CALENDAR');

-- NOTE: Prisma cannot model the pgvector HNSW index (embedding_vector_hnsw, created via raw SQL
-- in the init migration), so `migrate dev` emits a spurious `DROP INDEX "embedding_vector_hnsw"`
-- here. That drop is removed by hand: dropping it would delete the pgvector similarity index and
-- regress the embedding search path. The index is intentionally NOT represented in schema.prisma.

-- This migration is additive (reconciliation, spec section 1): it adds the OAuth-side identity pair
-- (ProviderConnection / ProviderAccount) ALONGSIDE the brain-side Connection / ConnectionSession
-- pair, which is left untouched. JOIN DIRECTION: ProviderConnection is standalone (no FK to
-- Connection); the ingest loop resolves the brain Connection by (workspaceId, provider). Flagged for
-- review (spec Risks: brain Connection vs OAuth ProviderConnection join).

-- CreateTable
CREATE TABLE "ProviderConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" "ExternalProvider" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'NOT_CONNECTED',
    "accountLabel" TEXT,
    "accountUrl" TEXT,
    "credentialId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "credentialId" TEXT,
    "provider" "ExternalProvider" NOT NULL,
    "kind" "ProviderAccountKind" NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'NOT_CONNECTED',
    "externalAccountId" TEXT NOT NULL,
    "displayName" TEXT,
    "accountUrl" TEXT,
    "lastError" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProviderConnection_credentialId_key" ON "ProviderConnection"("credentialId");

-- CreateIndex
CREATE INDEX "ProviderConnection_workspaceId_status_idx" ON "ProviderConnection"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderConnection_workspaceId_provider_key" ON "ProviderConnection"("workspaceId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderConnection_id_workspaceId_key" ON "ProviderConnection"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "ProviderAccount_workspaceId_provider_kind_status_idx" ON "ProviderAccount"("workspaceId", "provider", "kind", "status");

-- CreateIndex
CREATE INDEX "ProviderAccount_credentialId_idx" ON "ProviderAccount"("credentialId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderAccount_connectionId_kind_externalAccountId_key" ON "ProviderAccount"("connectionId", "kind", "externalAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderAccount_id_workspaceId_key" ON "ProviderAccount"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "ProviderConnection" ADD CONSTRAINT "ProviderConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderConnection" ADD CONSTRAINT "ProviderConnection_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "Credential"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderAccount" ADD CONSTRAINT "ProviderAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderAccount" ADD CONSTRAINT "ProviderAccount_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderAccount" ADD CONSTRAINT "ProviderAccount_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "Credential"("id") ON DELETE SET NULL ON UPDATE CASCADE;
