-- Add the GRANOLA value to the ExternalProvider enum (connector-platform Granola connector).
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so it stands alone.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'GRANOLA';
