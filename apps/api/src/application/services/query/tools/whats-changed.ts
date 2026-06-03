// whats_changed tool body (M2, the reflection flagship). Reports what changed in
// the brain over a transaction-time window [since, until ?? now]. A change is a
// BrainFact row that was INGESTED in the window (a new version landed). Each new
// row is paired with the row it superseded (via supersedesId) so the caller sees
// previousValue -> newValue. Keying on TRANSACTION time (ingestedAt), not valid
// time, answers "what did we LEARN since X", which is the reflection question.
//
// Optional entityType (mapped through the shared map; unmappable -> decline) and
// factKeys scope. Scope from ctx.workspaceId, under the ALS context.

import { ok, err } from "@connectai/result";
import { BrainStatus, type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { mapEntityType, ENTITY_TYPE_MAP_NOTE } from "./entity-type-map.js";
import { whatsChangedSchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const whatsChangedToolBody: ToolMetadata = defineTool({
  name: "whats_changed",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Report what changed in the brain over a given period (the reflection flagship). Pairs each new fact row with the row it superseded.",
  inputSchema: whatsChangedSchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const dbKinds = mapEntityType(input.entityType);
    if (dbKinds === null) {
      return err({
        code: "WHATS_CHANGED_UNMAPPABLE_ENTITY_TYPE",
        message: `entityType ${JSON.stringify(input.entityType)} has no brain equivalent (${ENTITY_TYPE_MAP_NOTE}).`,
        statusHint: 400,
      });
    }
    const since = new Date(input.since);
    const until = input.until ? new Date(input.until) : new Date();

    const where: Prisma.BrainFactWhereInput = {
      workspaceId: ctx.workspaceId,
      status: BrainStatus.APPROVED,
      // Transaction-time window: the version was LEARNED (ingested) in [since, until].
      ingestedAt: { gte: since, lte: until },
    };
    if (input.factKeys && input.factKeys.length > 0) {
      where.factKey = { in: input.factKeys };
    }
    if (dbKinds) where.derivedEntity = { kind: { in: dbKinds } };

    try {
      const client = getQueryPrisma();
      const changed = await client.brainFact.findMany({
        where,
        select: {
          id: true,
          factKey: true,
          statement: true,
          ingestedAt: true,
          validFrom: true,
          supersedesId: true,
          derivedEntityId: true,
          episodeId: true,
          breadcrumb: true,
        },
        orderBy: { ingestedAt: "asc" },
      });

      // Load the superseded predecessors for previousValue pairing.
      const predIds = changed
        .map((c) => c.supersedesId)
        .filter((x): x is string => Boolean(x));
      const predecessors =
        predIds.length > 0
          ? await client.brainFact.findMany({
              where: { workspaceId: ctx.workspaceId, id: { in: predIds } },
              select: { id: true, statement: true },
            })
          : [];
      const prevById = new Map(predecessors.map((p) => [p.id, p.statement]));

      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      const changes = changed.map((c) => ({
        id: c.id,
        entityId: c.derivedEntityId,
        factKey: c.factKey,
        previousValue: c.supersedesId ? (prevById.get(c.supersedesId) ?? null) : null,
        newValue: c.statement,
        transitionAt: c.ingestedAt,
        episodeId: c.episodeId,
        citation: c.breadcrumb,
      }));
      const citations: ToolCitation[] = changed.map((c) => ({
        id: c.id,
        statement: c.statement,
        breadcrumb: c.breadcrumb,
      }));
      return ok({ window: { since, until }, changes, citations, freshness });
    } catch (e) {
      return err({
        code: "WHATS_CHANGED_FAILED",
        message: "Change report failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
