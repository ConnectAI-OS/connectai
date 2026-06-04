-- Add the SLACK values for the connector-platform Slack connector.
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so each stands alone.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'SLACK';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'SLACK_CHANNEL';
