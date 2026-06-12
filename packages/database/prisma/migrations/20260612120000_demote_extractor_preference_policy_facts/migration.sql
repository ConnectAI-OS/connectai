-- CON-22 backfill: close the ED-10/SR-5 auto-approve gap for EXISTING rows.
--
-- Before CON-22 the general fact extractor wrote incidental PREFERENCE/POLICY
-- BrainFacts at status APPROVED (the sink default), so they were silently
-- auto-trusted by the APPROVED-only read paths (query_facts, the reply-draft
-- preference read, lookup_policy authority). The code fix routes NEW such facts
-- to PROPOSED; this one-shot data migration demotes the rows already written.
--
-- SAFE BY CONSTRUCTION:
--   * Targeted: only kind IN (PREFERENCE, POLICY) AND status = APPROVED.
--   * Preserves owner-confirmed prefs: rows whose breadcrumb.source is
--     'edit_learning' are OWNER edit-derived (commit-learning writes those
--     APPROVED on purpose: the edit IS the approval). They are excluded, so this
--     never demotes a confirmed preference. The dedicated preference miner already
--     writes PROPOSED, so it is outside the status = APPROVED filter entirely.
--   * Idempotent: a re-run finds no APPROVED rows of these kinds (already PROPOSED)
--     and updates nothing.
--   * Reversible + non-destructive: only the status enum flips. Statement, valid
--     intervals, breadcrumb, and confidence are untouched; an owner can approve any
--     demoted fact through the normal approval flow.
--   * Deference invariant intact: this does not create new intervals, so the
--     PROPOSED-never-clobbers-APPROVED rule in supersedeFact is unaffected.
--
-- All matching intervals (open and closed) are demoted so a historical as-of read
-- also never auto-trusts a mined belief.
UPDATE "BrainFact"
SET "status" = 'PROPOSED'::"BrainStatus"
WHERE "kind" IN ('PREFERENCE', 'POLICY')
  AND "status" = 'APPROVED'::"BrainStatus"
  AND COALESCE("breadcrumb" ->> 'source', '') <> 'edit_learning';
