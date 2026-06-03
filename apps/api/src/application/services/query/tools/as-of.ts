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
// "we cannot reconstruct that far back" is the texture the router needs. The
// decline is checked on BOTH temporal axes: the valid-time floor (earliest
// Episode.occurredAt) AND the transaction-time floor (earliest BrainFact
// ingestedAt). The latter matters during backfill, when the earliest occurredAt
// can precede the earliest ingestedAt: an asOf in that gap returns an empty set
// from the `ingestedAt <= asOf` predicate, which without the txn-floor guard
// would miscategorize "we hadn't learned anything yet" as "nothing was true
// then" (see the second guard in the body).
//
// NOTE: the model-supplied `asOf` (a past instant) is DISTINCT from the server
// as_of CLOCK (ctx.now, never a model arg). asOf is a legal schema field.

import { ok, err } from "@connectai/result";
import { BrainStatus, type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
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

    // COVERAGE-DECLINE across BOTH temporal axes (the decline-vs-empty texture).
    //
    // The fact predicate below gates on TRANSACTION time (`ingestedAt <= asOf`):
    // a fact only counts if the brain had LEARNED it by asOf. So the honest
    // coverage floor must also include the transaction-time axis, not just the
    // valid-time (occurredAt) axis. Two distinct floors:
    //
    //   - valid-time floor   = earliest Episode.occurredAt (freshness coverage):
    //     before this, nothing had OCCURRED that we cover.
    //   - txn-time floor      = earliest BrainFact.ingestedAt: before this, the
    //     brain had not LEARNED anything yet (e.g. during a backfill the earliest
    //     occurredAt can precede the earliest ingestedAt).
    //
    // An asOf before EITHER floor cannot be reconstructed: returning an empty
    // fact set would miscategorize "we hadn't learned anything yet" (txn-floor)
    // as "nothing was true then" (a real empty). Decline with coverage-limit
    // carrying the relevant floor instead.
    const validFloor = freshness.coverage.earliestCovered;
    const earliestFact = await client.brainFact.findFirst({
      where: { workspaceId: ctx.workspaceId, status: BrainStatus.APPROVED },
      orderBy: { ingestedAt: "asc" },
      select: { ingestedAt: true },
    });
    const txnFloor = earliestFact?.ingestedAt ?? null;

    if (validFloor && asOf < validFloor) {
      return ok({
        declined: true as const,
        reason: "coverage-limit" as const,
        detail:
          `I cannot reconstruct the brain that far back yet. The earliest covered date is ` +
          `${validFloor.toISOString()}; ${asOf.toISOString()} precedes it` +
          (freshness.coverage.backfilling ? " (still backfilling)." : "."),
        earliestCovered: validFloor,
        citations: [],
        freshness,
      });
    }
    if (txnFloor && asOf < txnFloor) {
      // asOf is after the earliest OCCURRENCE but before the brain had LEARNED
      // anything: this is "we hadn't learned anything yet", not "nothing was
      // true then". Decline with coverage-limit and surface the txn-time floor.
      return ok({
        declined: true as const,
        reason: "coverage-limit" as const,
        detail:
          `The brain had not learned anything by then. The earliest ingest (transaction) ` +
          `time is ${txnFloor.toISOString()}; ${asOf.toISOString()} precedes it, so I cannot ` +
          `reconstruct what was known at that instant` +
          (freshness.coverage.backfilling ? " (still backfilling)." : "."),
        earliestCovered: txnFloor,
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
