-- Add the LINEAR values for the connector-platform Linear connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'LINEAR';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'LINEAR_WORKSPACE';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'LINEAR_OAUTH';
