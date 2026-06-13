-- CON-34 PR2 (CON-51): the self-host license control-plane table.
-- Additive and reversible (drop table). Deployment-scoped (no workspaceId);
-- control-plane metadata only, outside the governed-raw zone (database.md).

-- CreateTable
CREATE TABLE "SelfHostLicense" (
    "id" TEXT NOT NULL,
    "rawToken" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "notBefore" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "graceDays" INTEGER NOT NULL,
    "claims" JSONB NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHeartbeatAt" TIMESTAMP(3),
    "clockHighWaterMark" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "SelfHostLicense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SelfHostLicense_importedAt_idx" ON "SelfHostLicense"("importedAt");
