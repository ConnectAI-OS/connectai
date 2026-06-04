-- Add ATTIO enum values for the connector-platform Attio connector.
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so each stands alone.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'ATTIO';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'ATTIO_WORKSPACE';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'ATTIO_OAUTH';
