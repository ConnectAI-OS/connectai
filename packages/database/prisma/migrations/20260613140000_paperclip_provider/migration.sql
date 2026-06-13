-- Paperclip connector (CON-78, CON-75 Phase 1): a read-only REST connector over the Paperclip control
-- plane, authenticated by an operator-pasted durable read token (BYO-token, CON-76) against an
-- operator-supplied base URL (host or IP). Three additive, non-breaking enum members. Idempotent.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'PAPERCLIP';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'PAPERCLIP_COMPANY';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'PAPERCLIP_TOKEN';
