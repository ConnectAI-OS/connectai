-- manual-rls.sql: defense-in-depth tenancy hardening for the q_* query surface
-- (agent-data-access Stage 1b'). Applied AFTER manual-views.sql; idempotent.
--
-- WHY THIS EXISTS (defense in depth):
-- manual-views.sql already makes every q_* view fail-closed via
--   WHERE "workspaceId" = current_setting('app.workspace_id', true)
-- and the structured_query runner sets that GUC per transaction. That GUC filter
-- is the PRIMARY gate. This file adds a second, independent gate so that even a
-- query that reaches a BASE table directly (bypassing the view) is workspace
-- scoped at the database, and so the querying role can only SELECT.
--
-- HOW IT WORKS:
--   (a) security_invoker on the 8 q_* views makes the base-table access inside
--       each view run as the CALLING role (Postgres 16), not the view owner. So
--       when the read-only `connectai_query` role queries a view, the base-table
--       RLS policies below are evaluated against that role and enforced. Without
--       security_invoker the view would read base tables as its (superuser) owner
--       and RLS would be bypassed.
--   (b) RLS on the 8 base tables restricts WHICH rows the read-only role can see
--       to the workspace named by the SAME GUC (app.workspace_id) the views
--       filter on. We do NOT use FORCE ROW LEVEL SECURITY: the table owner /
--       superuser the main app connects as keeps BYPASSING RLS, so the app's
--       existing Prisma $extends tenancy backstop is entirely unaffected. RLS
--       here binds only non-owner roles such as connectai_query.
--   (c) Grants give connectai_query SELECT only (no INSERT/UPDATE/DELETE) on the
--       base tables and the views. SELECT-only at the grant layer plus row
--       scoping at the RLS layer is the least-privilege read role.
--
-- THE ROLE:
-- connectai_query is created here as NOLOGIN purely so the GRANT statements
-- resolve in dev/test (where the role may not pre-exist). PRODUCTION creates it
-- out-of-band as a LOGIN role with a password and points QUERY_DATABASE_URL at
-- it; the structured_query path then connects as that role and RLS activates.
-- Until QUERY_DATABASE_URL is set, structured_query keeps using the default
-- (superuser) client and stays fail-closed via the GUC views alone.
--
-- ENABLING structured_query RLS IN PRODUCTION (ops):
--   1. Create / promote the role to LOGIN with a password (out-of-band, once):
--        ALTER ROLE connectai_query LOGIN PASSWORD '<strong-password>';
--        (or CREATE ROLE connectai_query LOGIN PASSWORD '<strong-password>';
--         if it does not yet exist, e.g. db:migrate has not run on this db).
--   2. Confirm the grants + RLS applied by db:migrate (which runs this file):
--        \dp q_episodes   -- shows connectai_query has SELECT on the q_* views
--        and the per-table RLS policies exist on the 8 base tables.
--   3. Set QUERY_DATABASE_URL to the connectai_query connection string
--        (postgresql://connectai_query:<password>@<host>/<db>) on the api and
--        loop-svc services, then redeploy. structured_query now connects as the
--        least-privilege role and base-table RLS activates.
--   If left unset the api logs a one-time warning (see runtime-deps.ts) and the
--   path stays safe via the GUC views.
--
-- No em dashes.
--
-- MAINTENANCE CONTRACT (binding invariant, do not break):
--   Every base table reachable from a q_* view MUST get a matching
--     ENABLE ROW LEVEL SECURITY + ws_isolation policy + GRANT SELECT
--   block here, AND every new q_* view MUST be set security_invoker=true.
--   These three lists (views set security_invoker, tables with RLS+policy,
--   tables/views with GRANT SELECT) are enumerated per-table by hand below and
--   MUST be maintained together: adding a base table to a q_* view, or adding a
--   new q_* view, without the matching entries here is a defense-in-depth hole.
--   The drift-guard test (apps/api/test/query/structured-query-rls.integration.test.ts)
--   asserts the live catalog against the hardcoded expected lists and FAILS CI
--   if this file drifts (a view missing security_invoker, or a base table
--   missing relrowsecurity or the ws_isolation policy). Keep both in sync.

-- (a) security_invoker so RLS on the base tables applies to the querying role.
-- NOTE: ALTER VIEW ... SET (security_invoker = true) requires PostgreSQL 16+
-- (prod runs pgvector/pgvector:pg16). On PG < 16 this is a no-op/error and the
-- base-table RLS below would be bypassed by the view owner.
ALTER VIEW q_episodes SET (security_invoker = true);
ALTER VIEW q_participants SET (security_invoker = true);
ALTER VIEW q_facts SET (security_invoker = true);
ALTER VIEW q_entities SET (security_invoker = true);
ALTER VIEW q_entity_edges SET (security_invoker = true);
ALTER VIEW q_summaries SET (security_invoker = true);
ALTER VIEW q_insights SET (security_invoker = true);
ALTER VIEW q_policies SET (security_invoker = true);

-- (b) Enable RLS + a per-workspace SELECT policy on each base table. No FORCE:
-- the owner / superuser app keeps bypassing RLS. Policy creation is idempotent
-- (DROP IF EXISTS then CREATE) so re-applying this file is safe.

ALTER TABLE "Episode" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "Episode";
CREATE POLICY ws_isolation ON "Episode"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "EpisodeParticipant" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "EpisodeParticipant";
CREATE POLICY ws_isolation ON "EpisodeParticipant"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "BrainFact" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "BrainFact";
CREATE POLICY ws_isolation ON "BrainFact"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "DerivedEntity" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "DerivedEntity";
CREATE POLICY ws_isolation ON "DerivedEntity"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "EntityEdge" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "EntityEdge";
CREATE POLICY ws_isolation ON "EntityEdge"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "Summary" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "Summary";
CREATE POLICY ws_isolation ON "Summary"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "Insight" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "Insight";
CREATE POLICY ws_isolation ON "Insight"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

ALTER TABLE "ProceduralRecord" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON "ProceduralRecord";
CREATE POLICY ws_isolation ON "ProceduralRecord"
  FOR SELECT USING ("workspaceId" = current_setting('app.workspace_id', true));

-- (c) The least-privilege read-only role. Created NOLOGIN here only so the GRANTs
-- below resolve in dev/test; production creates it as a LOGIN role + password
-- out-of-band (see header). DO block makes the create idempotent.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'connectai_query') THEN
    CREATE ROLE connectai_query NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO connectai_query;

-- SELECT only (no INSERT/UPDATE/DELETE) on each base table; RLS restricts rows.
GRANT SELECT ON "Episode" TO connectai_query;
GRANT SELECT ON "EpisodeParticipant" TO connectai_query;
GRANT SELECT ON "BrainFact" TO connectai_query;
GRANT SELECT ON "DerivedEntity" TO connectai_query;
GRANT SELECT ON "EntityEdge" TO connectai_query;
GRANT SELECT ON "Summary" TO connectai_query;
GRANT SELECT ON "Insight" TO connectai_query;
GRANT SELECT ON "ProceduralRecord" TO connectai_query;

-- SELECT on each curated view (the intended read surface for the role).
GRANT SELECT ON q_episodes TO connectai_query;
GRANT SELECT ON q_participants TO connectai_query;
GRANT SELECT ON q_facts TO connectai_query;
GRANT SELECT ON q_entities TO connectai_query;
GRANT SELECT ON q_entity_edges TO connectai_query;
GRANT SELECT ON q_summaries TO connectai_query;
GRANT SELECT ON q_insights TO connectai_query;
GRANT SELECT ON q_policies TO connectai_query;
