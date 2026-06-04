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
-- TENANCY: each view exposes "workspaceId" so the Stage 1c compiler injects the scope
-- predicate (WHERE "workspaceId" = $ctx). RLS + a least-privilege role is the deferred
-- Stage 1b' hardening. The views are NOT themselves workspace-filtered.
--
-- Idempotent (CREATE OR REPLACE), applied right after manual-indexes.sql. No em dashes.

CREATE OR REPLACE VIEW q_episodes AS
  SELECT "workspaceId", "id", "provider", "kind", "occurredAt", "coverageState",
         "lastMessageDirection", "messageCount", "createdAt"
  FROM "Episode";

CREATE OR REPLACE VIEW q_participants AS
  SELECT "workspaceId", "id", "episodeId", "participantHandle", "participantEntityId",
         "role", "isOwnerSide", "rawRoleTag", "provider", "occurredAt", "createdAt"
  FROM "EpisodeParticipant";

CREATE OR REPLACE VIEW q_facts AS
  SELECT "workspaceId", "id", "factKey", "kind", "statement", "confidence",
         "validFrom", "validTo", "ingestedAt", "expiredAt", "status",
         "derivedEntityId", "episodeId"
  FROM "BrainFact";

CREATE OR REPLACE VIEW q_entities AS
  SELECT "workspaceId", "id", "entityKey", "kind", "status", "createdAt"
  FROM "DerivedEntity";

CREATE OR REPLACE VIEW q_entity_edges AS
  SELECT "workspaceId", "id", "fromEntityId", "toEntityId", "kind", "createdAt"
  FROM "EntityEdge";

CREATE OR REPLACE VIEW q_summaries AS
  SELECT "workspaceId", "id", "granularity", "episodeId", "derivedEntityId",
         "clusterKey", "summaryText", "createdAt"
  FROM "Summary";

CREATE OR REPLACE VIEW q_insights AS
  SELECT "workspaceId", "id", "observation", "rationale", "confidence", "insightType",
         "relatedEntityId", "dedupeKey", "dismissedAt", "createdAt"
  FROM "Insight";

CREATE OR REPLACE VIEW q_policies AS
  SELECT "workspaceId", "id", "procedureKey", "title", "statement", "isCurrent",
         "status", "validFrom", "validTo", "createdAt"
  FROM "ProceduralRecord";
