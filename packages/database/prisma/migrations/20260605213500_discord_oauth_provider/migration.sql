-- Add Discord user-OAuth provider values for the no-bot read-only Discord connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'DISCORD';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'DISCORD_USER';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'DISCORD_OAUTH';
