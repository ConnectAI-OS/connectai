-- Add Microsoft 365 OAuth provider values for the read-only Microsoft Graph connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'MICROSOFT_365';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'MICROSOFT_365_USER';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'MICROSOFT_365_OAUTH';
