-- Add the GRANOLA_NOTES value to the ProviderAccountKind enum (Granola activation onboarding).
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so it stands alone.
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'GRANOLA_NOTES';
