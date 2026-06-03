-- CreateEnum
CREATE TYPE "CredentialType" AS ENUM ('GOOGLE', 'API_KEY', 'USERNAME_PASSWORD', 'SESSION_TOKEN', 'CUSTOM', 'GMAIL_OAUTH');

-- NOTE: Prisma cannot model the pgvector HNSW index (embedding_vector_hnsw, created via raw SQL
-- in the init migration), so `migrate dev` emits a spurious `DROP INDEX "embedding_vector_hnsw"`
-- here. That drop is removed by hand: dropping it would delete the pgvector similarity index and
-- regress the embedding search path. The index is intentionally NOT represented in schema.prisma.

-- CreateTable
CREATE TABLE "Credential" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" "CredentialType" NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Credential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Credential_workspaceId_type_createdAt_idx" ON "Credential"("workspaceId", "type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Credential_workspaceId_label_key" ON "Credential"("workspaceId", "label");

-- CreateIndex
CREATE UNIQUE INDEX "Credential_id_workspaceId_key" ON "Credential"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "Credential" ADD CONSTRAINT "Credential_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
