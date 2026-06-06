-- Pivot Discord to a bot-token API connector (Discord user OAuth cannot read channel message history
-- over REST). Add a DISCORD_BOT ProviderAccountKind and a DISCORD_BOT CredentialType alongside the
-- existing DISCORD provider. Additive and idempotent; the superseded DISCORD_USER / DISCORD_OAUTH
-- values are retained.

ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'DISCORD_BOT';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'DISCORD_BOT';
