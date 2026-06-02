// get_entity_history tool body (M2). Returns the full BI-TEMPORAL version chain
// of one entity's facts: closed + open rows, in transaction-time order
// (ingestedAt), so the caller can see how a fact (e.g. a deal stage) changed
// over time. Optional factKeys / since / until window over the transaction
// time. Each version carries valid-time + transaction-time + supersedesId +
// provenance + citation.

import { ok, err } from "@cobrain/result";
import { type Prisma } from "@cobrain/database";
import { defineTool, type ToolMetadata } from "@cobrain/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { getEntityHistorySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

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
