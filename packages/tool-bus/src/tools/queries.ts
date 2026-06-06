// The 8 MVP-0 read-side query tools.
//
// Schemas are the real model-visible argument shapes from
// planning/specs/company-brain-queryable-mvp/retrieval-tools-and-eval.md.
// `workspaceId` and the `as_of` clock are NEVER arguments (SR-1): they are
// bound out-of-band by the query layer and the registry rejects them
// structurally. The `audit` classifier (always verb=QUERY for reads) and the
// `persistence` redactors are real; the `execute` body is a thin stub
// (tools/common.ts) until the brain MVP lands the retrieval primitive.
//
// Redaction posture for queries: query inputs are structured arguments (no
// raw provider bodies), so the persistence redactor passes the args through
// for hashing. The one exception is `semantic_search.query` (free text the
// owner typed): it is replaced by a redacted sentinel before any ledger hash
// so a sensitive search phrase never lands in the ledger.

import { z } from 'zod';
import { defineTool, type ToolMetadata, type ToolView } from '../registry.js';
import { stubQueryExecute } from './common.js';

const SOURCE_TYPE = z.enum([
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
const ENTITY_TYPE = z.enum(["PERSON", "COMPANY", "DEAL", "PROJECT", "TOPIC"]);

/** Every read tool records a QUERY verb with no external mutation. */
function queryAudit(externalSystem: string | null = null): ToolView['audit'] {
  return {
    externalSystem,
    verbInferrer: () => 'QUERY',
    entityIdInferrer: () => null,
  };
}

/** Read tools need only READ on the brain capability. */
const BRAIN_READ: ToolView['requirements'] = {
  capability: 'brain.read',
  access: 'READ',
};

export const semanticSearchTool: ToolMetadata = defineTool({
  name: 'semantic_search',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Find the most relevant derived content across all connected sources for a natural-language query. Returns ranked passages with citations and a freshness stamp.',
  inputSchema: {
    query: z.string().min(1),
    topK: z.number().int().min(1).max(25).default(8),
    sourceTypes: z.array(SOURCE_TYPE).optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
  },
  audit: queryAudit(),
  persistence: {
    // The owner's free-text search phrase is replaced by a redacted sentinel
    // before any ledger hash. Build a FRESH allow-listed object (no `...input`
    // spread) so an undeclared model-attached key cannot pass through to the
    // ledger (tb-2). Structured filters are retained for forensics.
    input: (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      return {
        query: '[REDACTED:search-query]',
        topK: i['topK'] ?? null,
        sourceTypes: i['sourceTypes'] ?? null,
        dateFrom: i['dateFrom'] ?? null,
        dateTo: i['dateTo'] ?? null,
      };
    },
  },
  requiresApproval: false,
  execute: stubQueryExecute('semantic_search'),
});

export const queryFactsTool: ToolMetadata = defineTool({
  name: 'query_facts',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Return currently-valid facts matching a structured filter (the precise, non-semantic lookup path). Reads only status=approved, open valid_to rows.',
  inputSchema: {
    factKey: z.string().optional(),
    entityType: ENTITY_TYPE.optional(),
    valueEquals: z.string().optional(),
    valueIn: z.array(z.string()).optional(),
    limit: z.number().int().min(1).max(200).default(50),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('query_facts'),
});

export const getEntityTool: ToolMetadata = defineTool({
  name: 'get_entity',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Return the current consolidated view of one entity (person, company, deal, project) with its currently-valid facts, one-hop links, and source breadcrumbs. One of entityId or name is required.',
  inputSchema: {
    entityId: z.string().optional(),
    entityType: ENTITY_TYPE.optional(),
    name: z.string().optional(),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('get_entity'),
});

export const getEntityHistoryTool: ToolMetadata = defineTool({
  name: 'get_entity_history',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    "Return the full bi-temporal history of one entity's facts, showing how they changed over time, in transaction-time order following supersedes_id.",
  inputSchema: {
    entityId: z.string().min(1),
    factKeys: z.array(z.string()).optional(),
    since: z.string().optional(),
    until: z.string().optional(),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('get_entity_history'),
});

export const whatsChangedTool: ToolMetadata = defineTool({
  name: 'whats_changed',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Report what changed in the brain over a given period (the reflection flagship). Pairs each new fact row with the row it superseded.',
  inputSchema: {
    since: z.string().min(1),
    until: z.string().optional(),
    entityType: ENTITY_TYPE.optional(),
    factKeys: z.array(z.string()).optional(),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('whats_changed'),
});

export const asOfTool: ToolMetadata = defineTool({
  // NOTE: the tool NAME `as_of` is distinct from the server-bound `as_of`
  // transaction-time CLOCK. The model supplies `asOf` (the past instant to
  // reconstruct); it does NOT supply the runtime's as_of clock, which is
  // bound out-of-band and is forbidden as a schema field (SR-1).
  name: 'as_of',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Answer what was true at a specific past point in time (point-in-time reflection). Reconstructs the set of facts valid at asOf.',
  inputSchema: {
    asOf: z.string().min(1),
    entityId: z.string().optional(),
    entityType: ENTITY_TYPE.optional(),
    factKeys: z.array(z.string()).optional(),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('as_of'),
});

export const findStaleTool: ToolMetadata = defineTool({
  name: 'find_stale',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Surface entities needing attention (cold leads, overdue items, unanswered threads), parameterized. COLD_LEAD requires an open deal past the contact threshold.',
  inputSchema: {
    staleKind: z.enum(['COLD_LEAD', 'OVERDUE', 'UNANSWERED']),
    thresholdDays: z.number().int().min(1).max(365).default(14),
    entityType: ENTITY_TYPE.optional(),
    limit: z.number().int().min(1).max(100).default(25),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('find_stale'),
});

export const lookupPolicyTool: ToolMetadata = defineTool({
  name: 'lookup_policy',
  kind: 'QUERY',
  requirements: BRAIN_READ,
  description:
    'Resolve a procedural or policy question to the single current authoritative version with its source. Declines (ground-or-decline) if no confirmed authoritative version exists.',
  inputSchema: {
    topic: z.string().min(1),
    policyType: z.enum(['POLICY', 'PROCEDURE', 'PREFERENCE']).optional(),
  },
  audit: queryAudit(),
  requiresApproval: false,
  execute: stubQueryExecute('lookup_policy'),
});

// structured_query: count / aggregate / group / rank / time-bucket over the
// connected company data. The schema is RE-DECLARED byte-identically in
// apps/api (schemas.ts); the apps/api body (which holds the DSL->SQL compiler +
// the GUC-scoped runner) is registered at boot INSTEAD of this stub.
const SQ_SOURCE = z.enum(["episodes","participants","facts","entities","entity_edges","summaries","insights","policies"]);
const SQ_OP = z.enum(["eq","neq","gt","gte","lt","lte","in"]);
const SQ_VALUE = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]);
const SQ_JOIN_KEY = z.enum(["participants_also_in","participant_episode","fact_entity"]);

export const structuredQueryTool: ToolMetadata = defineTool({
  name: "structured_query",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Count, aggregate, group, rank, or time-bucket over the connected company data (how many, how often, who most). Returns numeric/grouped results with a freshness stamp.",
  inputSchema: {
    source: SQ_SOURCE,
    filters: z.array(z.object({ field: z.string().min(1), op: SQ_OP, value: SQ_VALUE })).max(10).optional(),
    timeRange: z.object({ field: z.string().min(1), from: z.string().optional(), to: z.string().optional() }).optional(),
    groupBy: z.array(z.string().min(1)).max(3).optional(),
    aggregate: z.object({ fn: z.enum(["count","sum","avg","min","max"]), field: z.string().optional(), distinct: z.boolean().optional() }).optional(),
    timeBucket: z.object({ field: z.string().min(1), unit: z.enum(["day","week","month","year"]) }).optional(),
    orderBy: z.array(z.object({ key: z.string().min(1), dir: z.enum(["asc","desc"]).default("desc") })).max(3).optional(),
    join: z.object({ on: SQ_JOIN_KEY, filters: z.array(z.object({ field: z.string().min(1), op: SQ_OP, value: SQ_VALUE })).max(5).optional() }).optional(),
    limit: z.number().int().min(1).max(500).default(100),
  },
  audit: queryAudit(),
  persistence: {
    // The spec is structured arguments, but a filter VALUE can be owner text;
    // replace the whole spec with a sentinel before any ledger hash (mirrors
    // the apps/api body's redactor). A fresh allow-listed object (no spread).
    input: () => ({ spec: "[REDACTED:structured-query]" }),
  },
  requiresApproval: false,
  execute: stubQueryExecute("structured_query"),
});

export const QUERY_TOOLS: readonly ToolMetadata[] = [
  semanticSearchTool,
  queryFactsTool,
  getEntityTool,
  getEntityHistoryTool,
  whatsChangedTool,
  asOfTool,
  findStaleTool,
  lookupPolicyTool,
  structuredQueryTool,
];
