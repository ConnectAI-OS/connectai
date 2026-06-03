// get_entity tool body (M2). Returns the current consolidated view of one
// entity: its currently-valid facts, one-hop EntityEdge links, breadcrumbs, and
// freshness. One of entityId / name is required (boundary validator). Resolves
// by entityId or by a case-insensitive entityKey match (the hashed/opaque
// handle), scoped to the workspace. Not-found is a typed decline, never a
// fabrication.

import { ok, err } from "@connectai/result";
import { BrainStatus, type Prisma } from "@connectai/database";
import { defineTool, type ToolMetadata } from "@connectai/tool-bus";
import { loadFreshness } from "../freshness.js";
import { getQueryPrisma } from "./runtime-deps.js";
import { mapEntityType, ENTITY_TYPE_MAP_NOTE } from "./entity-type-map.js";
import { getEntitySchema, QUERY_AUDIT, BRAIN_READ } from "./schemas.js";
import type { ToolCitation } from "./result-types.js";

export const getEntityToolBody: ToolMetadata = defineTool({
  name: "get_entity",
  kind: "QUERY",
  requirements: BRAIN_READ,
  description:
    "Return the current consolidated view of one entity (person, company, deal, project) with its currently-valid facts, one-hop links, and source breadcrumbs. One of entityId or name is required.",
  inputSchema: getEntitySchema,
  audit: QUERY_AUDIT,
  requiresApproval: false,
  execute: async (input, ctx) => {
    if (!input.entityId && !input.name) {
      return err({
        code: "GET_ENTITY_MISSING_SELECTOR",
        message: "get_entity requires one of entityId or name.",
        statusHint: 400,
      });
    }
    const dbKinds = mapEntityType(input.entityType);
    if (dbKinds === null) {
      return err({
        code: "GET_ENTITY_UNMAPPABLE_ENTITY_TYPE",
        message: `entityType ${JSON.stringify(input.entityType)} has no brain equivalent (${ENTITY_TYPE_MAP_NOTE}).`,
        statusHint: 400,
      });
    }

    const where: Prisma.DerivedEntityWhereInput = {
      workspaceId: ctx.workspaceId,
      supersededAt: null,
    };
    if (input.entityId) where.id = input.entityId;
    if (input.name) where.entityKey = { contains: input.name, mode: "insensitive" };
    if (dbKinds) where.kind = { in: dbKinds };

    try {
      const client = getQueryPrisma();
      const entity = await client.derivedEntity.findFirst({
        where,
        select: {
          id: true,
          entityKey: true,
          kind: true,
          attributes: true,
          breadcrumb: true,
        },
      });
      const freshness = await loadFreshness(ctx.workspaceId, new Date(), client);
      if (!entity) {
        return ok({
          declined: true as const,
          reason: "no-grounding" as const,
          detail: "No matching entity is on record in this workspace.",
          citations: [],
          freshness,
        });
      }

      const [facts, edgesFrom, edgesTo] = await Promise.all([
        client.brainFact.findMany({
          where: {
            workspaceId: ctx.workspaceId,
            derivedEntityId: entity.id,
            status: BrainStatus.APPROVED,
            validTo: null,
            expiredAt: null,
          },
          select: { id: true, factKey: true, statement: true, validFrom: true, breadcrumb: true },
          orderBy: { confidence: "desc" },
        }),
        client.entityEdge.findMany({
          where: { workspaceId: ctx.workspaceId, fromEntityId: entity.id },
          select: { kind: true, toEntityId: true },
        }),
        client.entityEdge.findMany({
          where: { workspaceId: ctx.workspaceId, toEntityId: entity.id },
          select: { kind: true, fromEntityId: true },
        }),
      ]);

      const citations: ToolCitation[] = facts.map((f) => ({
        id: f.id,
        statement: f.statement,
        breadcrumb: f.breadcrumb,
      }));
      return ok({
        entity: {
          id: entity.id,
          entityKey: entity.entityKey,
          kind: entity.kind,
          attributes: entity.attributes,
          citation: entity.breadcrumb,
        },
        facts: facts.map((f) => ({
          id: f.id,
          factKey: f.factKey,
          statement: f.statement,
          validFrom: f.validFrom,
          citation: f.breadcrumb,
        })),
        links: [
          ...edgesFrom.map((e) => ({ direction: "out" as const, kind: e.kind, entityId: e.toEntityId })),
          ...edgesTo.map((e) => ({ direction: "in" as const, kind: e.kind, entityId: e.fromEntityId })),
        ],
        citations,
        freshness,
      });
    } catch (e) {
      return err({
        code: "GET_ENTITY_FAILED",
        message: "Entity lookup failed for the workspace.",
        statusHint: 500,
        details: { error: e instanceof Error ? e.message : String(e) },
      });
    }
  },
});
