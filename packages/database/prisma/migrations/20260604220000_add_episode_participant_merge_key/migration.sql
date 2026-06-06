-- IDENTITY_LABELS_FOLLOWUP.md Phase 2 (person-merge): a DENORMALIZED merge key + bulk flag on the
-- activity-graph edge, so the "who emails me most" ranking can GROUP BY a single column (the compiler
-- cannot group by a join column). personKey is an opaque grouping token ("name:<normalized>" when a
-- clean display name corroborates a merge, else "handle:<opaque handle>"); isBulk excludes
-- automated / role / no-reply senders from the human ranking. Both are derived, non-PII
-- (database.md section 3). Hand-written ADD COLUMN, idempotent on the throwaway test DB via the
-- standard migrate-deploy path.
-- AlterTable
ALTER TABLE "EpisodeParticipant" ADD COLUMN "personKey" TEXT;
ALTER TABLE "EpisodeParticipant" ADD COLUMN "isBulk" BOOLEAN NOT NULL DEFAULT false;
