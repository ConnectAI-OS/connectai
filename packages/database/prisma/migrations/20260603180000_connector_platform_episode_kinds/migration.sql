-- Add shared EpisodeKind values for the next connector batch platform foundation.
-- Additive, non-breaking. ADD VALUE cannot run inside a transaction block, so each stands alone.
ALTER TYPE "EpisodeKind" ADD VALUE IF NOT EXISTS 'ISSUE_TRACKER_ITEM';
ALTER TYPE "EpisodeKind" ADD VALUE IF NOT EXISTS 'CRM_RECORD';
ALTER TYPE "EpisodeKind" ADD VALUE IF NOT EXISTS 'PAYMENT';
ALTER TYPE "EpisodeKind" ADD VALUE IF NOT EXISTS 'SUPPORT_TICKET';
