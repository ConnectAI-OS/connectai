// query_facts tool body (M2). The precise, non-semantic lookup path: returns
// CURRENTLY-VALID facts matching a structured filter.
//
// "Currently valid" = status APPROVED, open valid-time (validTo: null) and not
// transaction-expired (expiredAt: null). Optional filters: factKey, an
// entityType narrowed via the owning DerivedEntity.kind (mapped through the
// shared entity-type map; an unmappable kind DECLINES rather than silently
// dropping the filter), and a value match (valueEquals / valueIn against the
// fact statement).
//
// Scope is read from ctx.workspaceId; the typed-client read runs under the ALS
// context so the $extends tenancy backstop covers it.

import { ok, err } from "@connectai/result";
import { BrainStatus, type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { mapEntityType, ENTITY_TYPE_MAP_NOTE } from "./entity-type-map.js";
import { queryFactsSchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const queryFactsToolBody: ToolMetadata = defineTool({
  name: "query_facts",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Return currently-valid facts matching a structured filter (the precise, non-semantic lookup path). Reads only status=approved, open valid_to rows.",
  inputSchema: queryFactsSchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    const dbKinds = mapEntityType(input.entityType);
    if (dbKinds === null) {
      // Unmappable model entityType: decline rather than widen the result.
      return err({
        code: "QUERY_FACTS_UNMAPPABLE_ENTITY_TYPE",
        message: `entityType ${JSON.stringify(input.entityType)} has no brain equivalent (${ENTITY_TYPE_MAP_NOTE}).`,
        statusHint: 400,
      });
    }

    const where: Prisma.BrainFactWhereInput = {
      workspaceId: ctx.workspaceId,
      status: BrainStatus.APPROVED,
      validTo: null,
      expiredAt: null,
    };
    if (input.factKey) where.factKey = input.factKey;
    if (dbKinds) where.derivedEntity = { kind: { in: dbKinds } };
    if (input.valueEquals) {
      where.statement = { contains: input.valueEquals, mode: "insensitive" };
    } else if (input.valueIn && input.valueIn.length > 0) {
      where.OR = input.valueIn.map((v) => ({
        statement: { contains: v, mode: "insensitive" as const },
      }));
    }

    try {
      const client = getQueryPrisma();
      const facts = await client.brainFact.findMany({
        where,
        select: {
          id: true,
          factKey: true,
          statement: true,
          validFrom: true,
          status: true,
          breadcrumb: true,
          derivedEntityId: true,
        },
        take: input.limit,
        orderBy: { confidence: "desc" },
      });
      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      const citations: ToolCitation[] = facts.map((f) => ({
        id: f.id,
        statement: f.statement,
        breadcrumb: f.breadcrumb,
      }));
      return ok({
        facts: facts.map((f) => ({
          id: f.id,
          factKey: f.factKey,
          statement: f.statement,
          value: f.statement,
          validFrom: f.validFrom,
          status: f.status,
          entityId: f.derivedEntityId,
          citation: f.breadcrumb,
        })),
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "QUERY_FACTS_FAILED",
        message: "Fact lookup failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
