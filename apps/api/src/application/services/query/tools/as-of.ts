// as_of tool body (M2, point-in-time reflection). Reconstructs the set of facts
// VALID at a past instant `asOf`. Bi-temporal predicate (review focus):
//   validFrom <= asOf < (validTo ?? +inf)   (valid-time interval contains asOf)
//   AND ingestedAt <= asOf                  (the brain had LEARNED it by asOf)
// The transaction-time bound is load-bearing: it excludes facts that became
// known only AFTER asOf, so the answer is what was knowable then, not now.
//
// COVERAGE-DECLINE (eval Q15 / Group D): when `asOf` precedes the earliest
// synthesized coverage window, the honest answer is NOT an empty fact set
// (which reads as "nothing was true then"); it is a coverage-limit decline
// carrying the earliest covered date. Distinguishing "no facts valid then" from
// "we cannot reconstruct that far back" is the texture the router needs.
//
// NOTE: the model-supplied `asOf` (a past instant) is DISTINCT from the server
// as_of CLOCK (ctx.now, never a model arg). asOf is a legal schema field.

import { ok, err } from "@cobrain/result";
import { BrainStatus, type Prisma } from "@cobrain/database";
import { defineTool, type ToolMetadata } from "@cobrain/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { mapEntityType, ENTITY_TYPE_MAP_NOTE } from "./entity-type-map.js";
import { asOfSchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const asOfToolBody: ToolMetadata = defineTool({
  name: "as_of",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Answer what was true at a specific past point in time (point-in-time reflection). Reconstructs the set of facts valid at asOf.",
  inputSchema: asOfSchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const dbKinds = mapEntityType(input.entityType);
    if (dbKinds === null) {
      return err({
        code: "AS_OF_UNMAPPABLE_ENTITY_TYPE",
        message: `entityType ${JSON.stringify(input.entityType)} has no brain equivalent (${ENTITY_TYPE_MAP_NOTE}).`,
        statusHint: 400,
      });
    }
    const asOf = new Date(input.asOf);
    const client = getQueryPrisma();
    const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);

    // COVERAGE-DECLINE: asOf precedes the earliest synthesized episode.
    const earliest = freshness.coverage.earliestCovered;
    if (earliest && asOf < earliest) {
      return ok({
        declined: true as const,
        reason: "coverage-limit" as const,
        detail:
          `I cannot reconstruct the brain that far back yet. The earliest covered date is ` +
          `${earliest.toISOString()}; ${asOf.toISOString()} precedes it` +
          (freshness.coverage.backfilling ? " (still backfilling)." : "."),
        earliestCovered: earliest,
        citations: [],
        freshness,
      });
    }

    const where: Prisma.BrainFactWhereInput = {
      workspaceId: ctx.workspaceId,
      status: BrainStatus.APPROVED,
      validFrom: { lte: asOf },
      // validTo is null (still open) OR strictly after asOf: the valid interval
      // [validFrom, validTo) contains asOf.
      OR: [{ validTo: null }, { validTo: { gt: asOf } }],
      // Transaction-time bound: the fact had been learned by asOf.
      ingestedAt: { lte: asOf },
    };
    if (input.entityId) where.derivedEntityId = input.entityId;
    if (dbKinds) where.derivedEntity = { kind: { in: dbKinds } };
    if (input.factKeys && input.factKeys.length > 0) {
      where.factKey = { in: input.factKeys };
    }

    try {
      const facts = await client.brainFact.findMany({
        where,
        select: {
          id: true,
          factKey: true,
          statement: true,
          validFrom: true,
          validTo: true,
          derivedEntityId: true,
          breadcrumb: true,
        },
        orderBy: { factKey: "asc" },
      });
      const citations: ToolCitation[] = facts.map((f) => ({
        id: f.id,
        statement: f.statement,
        breadcrumb: f.breadcrumb,
      }));
      return ok({
        asOf,
        facts: facts.map((f) => ({
          id: f.id,
          factKey: f.factKey,
          value: f.statement,
          validFrom: f.validFrom,
          validTo: f.validTo,
          entityId: f.derivedEntityId,
          citation: f.breadcrumb,
        })),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "AS_OF_FAILED",
        message: "Point-in-time reconstruction failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
