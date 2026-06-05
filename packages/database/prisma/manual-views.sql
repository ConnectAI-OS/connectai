-- manual-views.sql: the curated, read-only q_* query surface (agent-data-access Stage 1b).
--
-- These views are the ONLY relations the structured_query DSL (Stage 1c) is allowed to
-- reference. Each view is a CURATED COLUMN ALLOWLIST over a durable brain table: it exposes
-- only privacy-safe derived columns and OMITS, by construction, every breadcrumb / raw-id /
-- ambiguous-JSON column. A query over a q_* view therefore cannot reach a forbidden field
-- (.claude/rules/database.md section 2): the column simply is not in the view.
--
-- Excluded everywhere: breadcrumb / breadcrumbs (re-fetch JSON), participantsHash (set hash),
-- externalId / per-message provider ids, rawRef, and DerivedEntity.attributes (ambiguous
-- derived metadata). Exposed text columns (statement, summaryText, observation, rationale,
-- title) are derived-synthesized text, allowed durable (section 3).
--
-- TENANCY (fail-closed via per-transaction GUC): raw SQL over these views bypasses the Prisma
-- $extends tenancy backstop, so an unscoped SELECT would otherwise return ALL tenants. To make
-- the views fail-closed, EVERY view carries
--   WHERE "workspaceId" = current_setting('app.workspace_id', true)
-- current_setting(..., true) returns NULL when the setting is unset, so the predicate is
-- NULL (never true) and an unscoped query returns ZERO rows: fail-closed. The trusted Stage 1c
-- query runtime sets the setting per query transaction from the server-bound workspaceId, with
--   SELECT set_config('app.workspace_id', <ctx.workspaceId>, true)
-- (the third arg true makes it transaction-local). The views can only ever return the rows of
-- the one workspace the runtime named. Full base-table RLS plus a least-privilege role remains
-- the Stage 1b' hardening (defense in depth): the GUC filter is the primary fail-closed gate,
-- RLS is the belt-and-braces backstop.
--
-- COLUMN STABILITY: CREATE OR REPLACE VIEW cannot drop, rename, or reorder existing output
-- columns, and these views reference base columns by name, so any migration that renames or
-- removes a base column in a q_* allowlist MUST update this file in the same change (it fails
-- db:migrate loudly otherwise).
--
-- Idempotent (CREATE OR REPLACE), applied right after manual-indexes.sql. No em dashes.

CREATE OR REPLACE VIEW q_episodes AS
  SELECT "workspaceId", "id", "provider", "kind", "occurredAt", "coverageState",
         "lastMessageDirection", "messageCount", "createdAt"
  FROM "Episode"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

-- "label" is the participant display-name/email carve-out (database.md section 3, founder
-- decision 2026-06-04). It is exposed here so the structured_query tool can render a
-- representative label per result group (label-first ranking), never to be GROUPED by (grouping
-- by label would split one person whose name renders differently across emails). It is a DISPLAY
-- LABEL only; every other forbidden value (raw bodies, subjects, transcripts, per-message ids)
-- stays out of this allowlist.
-- "personKey" + "isBulk" are the DENORMALIZED person-merge key + bulk flag (FOLLOWUP Phase 2): the
-- ranking GROUPS BY personKey (merging a person's addresses into one row) and FILTERS isBulk=false
-- (excluding automated/no-reply senders). Both are derived grouping tokens / flags, not raw content.
-- They are appended at the END of the SELECT (with "label") so CREATE OR REPLACE VIEW can add them
-- without a DROP (Postgres forbids reordering/inserting existing view columns under CREATE OR
-- REPLACE, so every NEW column must trail the prior column list).
-- personKey is COALESCEd to a per-handle bucket for LEGACY rows: this is the FORWARD-ONLY degrade.
-- A row whose "personKey" is NULL (ingested before the merge-key seam) ranks under its OWN per-handle
-- bucket ('handle:' || participantHandle), so legacy rows never collapse into one shared NULL bucket
-- and never FALSELY merge (e.g. a "GitHub" bulk sender cannot retro-merge into a human). Legacy rows
-- do NOT retro-merge a person's multiple addresses (that is the safe, un-merged Phase-1 behavior);
-- only NEW ingests, which carry a real personKey ("name:..." or "handle:..."), participate in merge.
CREATE OR REPLACE VIEW q_participants AS
  SELECT "workspaceId", "id", "episodeId", "participantHandle", "participantEntityId",
         "role", "isOwnerSide", "rawRoleTag", "provider", "occurredAt", "createdAt",
         "label",
         COALESCE("personKey", 'handle:' || "participantHandle") AS "personKey",
         "isBulk"
  FROM "EpisodeParticipant"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_facts AS
  SELECT "workspaceId", "id", "factKey", "kind", "statement", "confidence",
         "validFrom", "validTo", "ingestedAt", "expiredAt", "status",
         "derivedEntityId", "episodeId"
  FROM "BrainFact"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_entities AS
  SELECT "workspaceId", "id", "entityKey", "kind", "status", "createdAt"
  FROM "DerivedEntity"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_entity_edges AS
  SELECT "workspaceId", "id", "fromEntityId", "toEntityId", "kind", "createdAt"
  FROM "EntityEdge"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_summaries AS
  SELECT "workspaceId", "id", "granularity", "episodeId", "derivedEntityId",
         "summaryText", "createdAt"
  FROM "Summary"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_insights AS
  SELECT "workspaceId", "id", "observation", "rationale", "confidence", "insightType",
         "relatedEntityId", "dismissedAt", "createdAt"
  FROM "Insight"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);

CREATE OR REPLACE VIEW q_policies AS
  SELECT "workspaceId", "id", "procedureKey", "title", "statement", "isCurrent",
         "status", "validFrom", "validTo", "createdAt"
  FROM "ProceduralRecord"
  WHERE "workspaceId" = current_setting('app.workspace_id', true);
