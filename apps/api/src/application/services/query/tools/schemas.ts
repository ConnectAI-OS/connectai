// The 8 query tools' model-visible zod schemas, RE-DECLARED identically to
// packages/tool-bus/src/tools/queries.ts (M2).
//
// WHY RE-DECLARE (not import): the real tool BODIES live in apps/api (they need
// the F1-scoped prisma + the embed/dispatchLLMCall chokepoints, which tool-bus
// deliberately does not depend on). @connectai/tool-bus exports only its barrel
// (`.`); `queries.ts` is not deep-importable across the package boundary. So the
// schemas are re-declared here, byte-identical to the tool-bus copy, and these
// apps/api `defineTool`s are registered at boot INSTEAD of the tool-bus stubs.
// Because they are identical, the registry's forbidden-field + closed-schema
// guards run exactly the same (no `workspaceId` / `as_of` field; no passthrough).
// A drift test (registration.unit.test.ts) asserts these stay in lockstep with
// the tool-bus schemas by registering all 8 and confirming none throws.
//
// INVARIANT (SR-1, review focus): NONE of these declares `workspaceId` or the
// `as_of` clock. `semantic_search` etc. read scope from ctx.workspaceId and the
// server clock from ctx.now. The model-supplied `asOf` on `as_of` is a PAST
// instant to reconstruct (a legal field), distinct from the server as_of clock.

import { z } from 'zod';

export const SOURCE_TYPE = z.enum([
  "GMAIL",
  "CALENDAR",
  "GOOGLE_CALENDAR",
  "SLACK",
  "GRANOLA",
  "GITHUB",
  "INTERCOM",
  "QUICKBOOKS_ONLINE",
  "JIRA",
  "ZOOM",
  "STRIPE",
  "ATTIO",
  "HUBSPOT",
]);
export const ENTITY_TYPE = z.enum([
  "PERSON",
  "COMPANY",
  "DEAL",
  "PROJECT",
  "TOPIC",
]);

export const semanticSearchSchema = {
  query: z.string().min(1),
  topK: z.number().int().min(1).max(25).default(8),
  sourceTypes: z.array(SOURCE_TYPE).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
} as const;

export const queryFactsSchema = {
  factKey: z.string().optional(),
  entityType: ENTITY_TYPE.optional(),
  valueEquals: z.string().optional(),
  valueIn: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(200).default(50),
} as const;

export const getEntitySchema = {
  entityId: z.string().optional(),
  entityType: ENTITY_TYPE.optional(),
  name: z.string().optional(),
} as const;

export const getEntityHistorySchema = {
  entityId: z.string().min(1),
  factKeys: z.array(z.string()).optional(),
  since: z.string().optional(),
  until: z.string().optional(),
} as const;

export const whatsChangedSchema = {
  since: z.string().min(1),
  until: z.string().optional(),
  entityType: ENTITY_TYPE.optional(),
  factKeys: z.array(z.string()).optional(),
} as const;

// recent_activity (CON-26): a RECENCY DIGEST over the durable raw substrate, NOT in the
// classifier vocabulary. Broad, anchorless temporal queries ("what changed recently", "what's
// new", "catch me up") have no entity/keyword anchor, so semantic ANN returns nothing and the
// router hard-declines. This tool answers the recency QUESTION directly: the most recent raw
// chunks by occurrence time (one per episode), distinct from whats_changed (which keys on the
// transaction-time BrainFact layer, empty until synthesis has run). The router dispatches it
// deterministically as a fallback when a broad-temporal query grounded nothing; it is NOT
// model-selectable (kept out of QUERY_TOOL_NAMES) so it cannot perturb the local classifier's
// routing on the blessed demo scenarios. since/until are OPTIONAL ISO bounds on the item time
// (occurredAt); absent since = most-recent-overall.
export const recentActivitySchema = {
  since: z.string().optional(),
  until: z.string().optional(),
  limit: z.number().int().min(1).max(25).default(12),
} as const;

export const asOfSchema = {
  asOf: z.string().min(1),
  entityId: z.string().optional(),
  entityType: ENTITY_TYPE.optional(),
  factKeys: z.array(z.string()).optional(),
} as const;

export const findStaleSchema = {
  staleKind: z.enum(['COLD_LEAD', 'OVERDUE', 'UNANSWERED']),
  thresholdDays: z.number().int().min(1).max(365).default(14),
  entityType: ENTITY_TYPE.optional(),
  limit: z.number().int().min(1).max(100).default(25),
} as const;

export const lookupPolicySchema = {
  topic: z.string().min(1),
  policyType: z.enum(['POLICY', 'PROCEDURE', 'PREFERENCE']).optional(),
} as const;

// structured_query: the count / aggregate / group / rank / time-bucket DSL.
// RE-DECLARED byte-identically to the tool-bus stub (queries.ts). Closed
// objects, NO workspaceId / as_of, no passthrough (the registry guards reject
// any forbidden field; the drift test registers all stubs and asserts none
// throws). The compiler (compile-structured-query.ts) is the SQL chokepoint;
// this schema is only the model-visible argument shape.
const SQ_SOURCE = z.enum(["episodes","participants","facts","entities","entity_edges","summaries","insights","policies"]);
const SQ_OP = z.enum(["eq","neq","gt","gte","lt","lte","in"]);
const SQ_VALUE = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]);
const SQ_JOIN_KEY = z.enum(["participants_also_in","participant_episode","fact_entity"]);
export const structuredQuerySchema = {
  source: SQ_SOURCE,
  filters: z.array(z.object({ field: z.string().min(1), op: SQ_OP, value: SQ_VALUE })).max(10).optional(),
  timeRange: z.object({ field: z.string().min(1), from: z.string().optional(), to: z.string().optional() }).optional(),
  groupBy: z.array(z.string().min(1)).max(3).optional(),
  aggregate: z.object({ fn: z.enum(["count","sum","avg","min","max"]), field: z.string().optional(), distinct: z.boolean().optional() }).optional(),
  timeBucket: z.object({ field: z.string().min(1), unit: z.enum(["day","week","month","year"]) }).optional(),
  orderBy: z.array(z.object({ key: z.string().min(1), dir: z.enum(["asc","desc"]).default("desc") })).max(3).optional(),
  join: z.object({ on: SQ_JOIN_KEY, filters: z.array(z.object({ field: z.string().min(1), op: SQ_OP, value: SQ_VALUE })).max(5).optional() }).optional(),
  limit: z.number().int().min(1).max(500).default(100),
} as const;

/** Audit classifier shared by every read tool: a QUERY verb, no mutation. */
export const QUERY_AUDIT = {
  externalSystem: null,
  verbInferrer: () => 'QUERY' as const,
  entityIdInferrer: () => null,
};

/** Read tools need only READ on the brain capability. */
export const BRAIN_READ = {
  capability: 'brain.read',
  access: 'READ' as const,
};
