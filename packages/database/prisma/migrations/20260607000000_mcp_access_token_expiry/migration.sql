-- MCP PAT expiry: optional user-chosen expiry (null = never). Enforced at resolve
-- time and excluded from the active-PAT cap. Additive, nullable, no backfill.

-- AlterTable
ALTER TABLE "McpAccessToken" ADD COLUMN "expiresAt" TIMESTAMP(3);
