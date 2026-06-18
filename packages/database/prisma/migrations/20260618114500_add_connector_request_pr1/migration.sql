-- CreateEnum
CREATE TYPE "ConnectorRequestSource" AS ENUM ('MARKETING', 'SAAS_CONNECTIONS', 'SELFHOST_CONNECTIONS');

-- CreateEnum
CREATE TYPE "ConnectorRequestDeploymentMode" AS ENUM ('UNKNOWN', 'SAAS', 'SELFHOST');

-- CreateEnum
CREATE TYPE "ConnectorRequestAccessMode" AS ENUM ('READ_ONLY', 'READ_WRITE');

-- CreateEnum
CREATE TYPE "ConnectorRequestStatus" AS ENUM (
    'ACCEPTED',
    'DEDUPED',
    'TRIAGING',
    'REJECTED',
    'PAPERCLIP_CREATED',
    'RESEARCHING',
    'BUILDING',
    'AWAITING_REVIEW',
    'WAITING_ON_PROVIDER',
    'RELEASED_SAAS',
    'RELEASED_SELFHOST',
    'BLOCKED',
    'FAILED'
);

-- CreateEnum
CREATE TYPE "ConnectorRequestReleaseState" AS ENUM (
    'NOT_STARTED',
    'CODE_IN_PROGRESS',
    'PROOF_RUNNING',
    'WAITING_ON_REVIEW',
    'WAITING_ON_PROVIDER',
    'READY_FOR_SAAS_RELEASE',
    'RELEASED_TO_SAAS',
    'READY_FOR_SELFHOST_RELEASE',
    'RELEASED_TO_SELFHOST',
    'BLOCKED'
);

-- CreateTable
CREATE TABLE "ConnectorRequest" (
    "id" TEXT NOT NULL,
    "providerSlug" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "providerUrl" TEXT NOT NULL,
    "source" "ConnectorRequestSource" NOT NULL,
    "deploymentMode" "ConnectorRequestDeploymentMode" NOT NULL DEFAULT 'UNKNOWN',
    "requestedAccessMode" "ConnectorRequestAccessMode" NOT NULL,
    "workEmail" TEXT NOT NULL,
    "useCaseSummary" TEXT NOT NULL,
    "exampleTaskOrQuestion" TEXT,
    "documentationUrl" TEXT,
    "urgency" TEXT,
    "existingWorkaround" TEXT,
    "selfHostReplyContext" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "status" "ConnectorRequestStatus" NOT NULL DEFAULT 'ACCEPTED',
    "releaseState" "ConnectorRequestReleaseState" NOT NULL DEFAULT 'NOT_STARTED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectorRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorRequest_dedupeKey_key" ON "ConnectorRequest"("dedupeKey");

-- CreateIndex
CREATE INDEX "ConnectorRequest_providerSlug_idx" ON "ConnectorRequest"("providerSlug");

-- CreateIndex
CREATE INDEX "ConnectorRequest_status_idx" ON "ConnectorRequest"("status");

-- CreateIndex
CREATE INDEX "ConnectorRequest_releaseState_idx" ON "ConnectorRequest"("releaseState");
