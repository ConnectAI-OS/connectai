-- Add Intercom enum values for the connector-platform Intercom connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'INTERCOM';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'INTERCOM_WORKSPACE';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'INTERCOM_OAUTH';
