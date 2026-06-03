-- Add the NOTION values for the connector-platform Notion connector.
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so each stands alone.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'NOTION';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'NOTION_WORKSPACE';
