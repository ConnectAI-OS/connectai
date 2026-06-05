-- Add Calendly provider enum values for OAuth onboarding and live connector dispatch.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'CALENDLY';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'CALENDLY_USER';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'CALENDLY_OAUTH';
