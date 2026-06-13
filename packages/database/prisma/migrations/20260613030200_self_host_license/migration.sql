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
    "clockHighWaterMark" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SelfHostLicense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SelfHostLicense_licenseId_idx" ON "SelfHostLicense"("licenseId");
