-- Add SLACK_OAUTH and NOTION_OAUTH to the CredentialType enum (Slack/Notion OAuth onboarding).
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so they stand alone.
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'SLACK_OAUTH';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'NOTION_OAUTH';
