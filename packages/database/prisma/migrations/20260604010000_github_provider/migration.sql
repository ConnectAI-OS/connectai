-- Add GitHub values for the connector-platform GitHub connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'GITHUB';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'GITHUB_INSTALLATION';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'GITHUB_APP';
