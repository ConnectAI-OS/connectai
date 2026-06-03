// get_entity_history tool body (M2). Returns the full BI-TEMPORAL version chain
// of one entity's facts: closed + open rows, in transaction-time order
// (ingestedAt), so the caller can see how a fact (e.g. a deal stage) changed
// over time. Optional factKeys / since / until window over the transaction
// time. Each version carries valid-time + transaction-time + supersedesId +
// provenance + citation.

import { ok, err } from "@connectai/result";
import { type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { getEntityHistorySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

// HARD ceiling on the version-chain read. The model-facing schema declares no
// `limit` field (a full history is the point), so neither the dispatch
// parse-and-strip nor a schema default can bound it: an entity with a
// pathologically long fact-version chain would otherwise be an unbounded read.
// Cap the rows at a generous ceiling (transaction-time ASC, so the OLDEST
// versions are kept and the chain reads from its origin) so the read is always
// bounded regardless of the dispatch path. This is a safety bound, not a
// product pager; a chain longer than this is not a real MVP-0 case.
const MAX_HISTORY_VERSIONS = 500;

export const getEntityHistoryToolBody: ToolMetadata = defineTool({
  name: "get_entity_history",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Return the full bi-temporal history of one entity's facts, showing how they changed over time, in transaction-time order following supersedes_id.",
  inputSchema: getEntityHistorySchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const where: Prisma.BrainFactWhereInput = {
      workspaceId: ctx.workspaceId,
      derivedEntityId: input.entityId,
    };
    if (input.factKeys && input.factKeys.length > 0) {
      where.factKey = { in: input.factKeys };
    }
    // The window is over TRANSACTION time (ingestedAt): when the brain learned
    // the fact, not when it was valid in the world.
    if (input.since) where.ingestedAt = { gte: new Date(input.since) };
    if (input.until) {
      where.ingestedAt = { ...(where.ingestedAt as object), lte: new Date(input.until) };
    }

    try {
      const client = getQueryPrisma();
      const versions = await client.brainFact.findMany({
        where,
        select: {
          id: true,
          factKey: true,
          statement: true,
          validFrom: true,
          validTo: true,
          ingestedAt: true,
          expiredAt: true,
          supersedesId: true,
          episodeId: true,
          breadcrumb: true,
        },
        orderBy: { ingestedAt: "asc" },
        take: MAX_HISTORY_VERSIONS,
      });
      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      const citations: ToolCitation[] = versions.map((v) => ({
        id: v.id,
        statement: v.statement,
        breadcrumb: v.breadcrumb,
      }));
      return ok({
        entityId: input.entityId,
        versions: versions.map((v) => ({
          id: v.id,
          factKey: v.factKey,
          value: v.statement,
          validFrom: v.validFrom,
          validTo: v.validTo,
          ingestedAt: v.ingestedAt,
          expiredAt: v.expiredAt,
          supersedesId: v.supersedesId,
          episodeId: v.episodeId,
          citation: v.breadcrumb,
        })),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "GET_ENTITY_HISTORY_FAILED",
        message: "Entity history lookup failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
