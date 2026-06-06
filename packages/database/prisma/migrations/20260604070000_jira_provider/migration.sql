-- Add Jira enum values for the connector-platform Jira connector.
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so each stands alone.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'JIRA';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'JIRA_SITE';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'JIRA_OAUTH';
