// Brain controller (M5b). The "it already gets my business" read surface
// (design-brief surface 11). All authRequired:true, session-scoped (SR-1),
// DERIVED rows only.
//
// UI/AGENT PARITY: the entity DETAIL routes through the M2 `get_entity` typed
// tool body via the tool-bus binding (dispatchQueryTool), so the brain view reads
// the SAME tool the agent loop reads (no divergent UI query). The entity LIST and
// the summaries list are thin workspace-scoped reads (no list tool exists; a thin
// read controller is acceptable per the M5 doc).
//
// PRIVACY (BINDING, database.md section 3): derived entity labels (entityKey is
// the opaque/hashed handle), BrainFact.statement, Summary.summaryText, and
// breadcrumbs only. NO raw body / subject / name / address.

import { BrainStatus, type PrismaClient } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { toAppContext } from "../transport/context.js";
import { dispatchQueryTool } from "../application/services/query/tool-bus-binding.js";
import type {
  GetBrainEntitiesSchema,
  GetBrainEntitySchema,
  GetBrainSummariesSchema,
  GetBrainSuggestionsSchema,
} from "../openapi/registry.js";

const MAX_ENTITIES = 200;
const MAX_SUMMARIES = 100;

export function createBrainController(prisma: PrismaClient) {
  return {
    async listEntities(
      req: ApiRequest<GetBrainEntitiesSchema>,
    ): Promise<ApiResponse<GetBrainEntitiesSchema>> {
      const rows = await prisma.derivedEntity.findMany({
        where: { workspaceId: req.workspaceId, supersededAt: null },
        select: { id: true, entityKey: true, kind: true, breadcrumb: true },
        orderBy: { createdAt: "desc" },
        take: MAX_ENTITIES,
      });

      // B4: fold a derived one-line descriptor (the entity's top current fact
      // statement) into the list, so the knowledge-bank Entities category reads as
      // "what we know" instead of just an opaque key. One bulk query (no N+1);
      // top statement per entity. The current-fact filter (status:APPROVED,
      // validTo:null, expiredAt:null) and the confidence-desc ordering MIRROR the
      // get_entity detail reader (get-entity.ts), so the list descriptor and the
      // entity-detail facts[0] always agree. BrainFact statements are DERIVED text
      // (database.md), never a raw body.
      const descriptorByEntity = new Map<string, string>();
      if (rows.length > 0) {
        const facts = await prisma.brainFact.findMany({
          where: {
            workspaceId: req.workspaceId,
            derivedEntityId: { in: rows.map((r) => r.id) },
            status: BrainStatus.APPROVED,
            validTo: null,
            expiredAt: null,
          },
          select: { derivedEntityId: true, statement: true },
          orderBy: { confidence: "desc" },
        });
        for (const f of facts) {
          if (f.derivedEntityId && !descriptorByEntity.has(f.derivedEntityId)) {
            descriptorByEntity.set(f.derivedEntityId, f.statement);
          }
        }
      }

      return {
        ok: true,
        data: {
          entities: rows.map((r) => ({
            id: r.id,
            // entityKey is the opaque/derived handle (allowed durable), never a
            // raw display name or address.
            label: r.entityKey,
            kind: r.kind,
            // B4: the top current fact statement (derived), or null when the
            // entity has no current fact yet.
            descriptor: descriptorByEntity.get(r.id) ?? null,
            breadcrumb: r.breadcrumb,
          })),
        },
      };
    },

    async getEntity(
      req: ApiRequest<GetBrainEntitySchema>,
    ): Promise<ApiResponse<GetBrainEntitySchema>> {
      // Route through the M2 get_entity tool body (UI/agent parity). The binding
      // injects workspaceId + the server clock out-of-band (never model args).
      const ctx = toAppContext(req);
      const result = await dispatchQueryTool(ctx, "get_entity", {
        entityId: req.params.id,
      });

      if (!result.ok) {
        // FIX-3: a genuine not-found is the `data.declined` path below (a 200 with
        // notFound:true). `!result.ok` fires ONLY on real failures (GET_ENTITY_FAILED
        // statusHint 500; the missing-selector / unmappable 400s). Masking those as
        // notFound would render a transient DB outage as "entity not found",
        // indistinguishable from a deletion. Propagate the real error status instead.
        return {
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            statusHint: result.error.statusHint ?? 500,
            details: result.error.details,
          },
        };
      }

      const data = result.data as {
        declined?: boolean;
        entity?: {
          id: string;
          entityKey: string;
          kind: string;
          citation: unknown;
        };
        facts?: {
          id: string;
          factKey: string;
          statement: string;
          validFrom: Date | string | null;
          citation: unknown;
        }[];
        links?: { direction: "in" | "out"; kind: string; entityId: string }[];
      };

      if (data.declined || !data.entity) {
        return {
          ok: true,
          data: {
            entity: { id: req.params.id, label: "", kind: "", descriptor: null, breadcrumb: null },
            facts: [],
            links: [],
            notFound: true,
          },
        };
      }

      return {
        ok: true,
        data: {
          entity: {
            id: data.entity.id,
            label: data.entity.entityKey,
            kind: data.entity.kind,
            // B4: the detail view surfaces the full facts list below, so the
            // descriptor mirrors the top fact (or null).
            descriptor: data.facts?.[0]?.statement ?? null,
            breadcrumb: data.entity.citation,
          },
          facts: (data.facts ?? []).map((f) => ({
            id: f.id,
            factKey: f.factKey,
            statement: f.statement,
            validFrom:
              f.validFrom == null
                ? null
                : typeof f.validFrom === "string"
                  ? f.validFrom
                  : f.validFrom.toISOString(),
            breadcrumb: f.citation,
          })),
          links: data.links ?? [],
          notFound: false,
        },
      };
    },

    async listSummaries(
      req: ApiRequest<GetBrainSummariesSchema>,
    ): Promise<ApiResponse<GetBrainSummariesSchema>> {
      const rows = await prisma.summary.findMany({
        where: { workspaceId: req.workspaceId, supersededAt: null },
        select: {
          id: true,
          granularity: true,
          summaryText: true,
          breadcrumbs: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: MAX_SUMMARIES,
      });
      return {
        ok: true,
        data: {
          summaries: rows.map((r) => ({
            id: r.id,
            granularity: r.granularity,
            summaryText: r.summaryText,
            breadcrumbs: r.breadcrumbs,
            createdAt: r.createdAt.toISOString(),
          })),
        },
      };
    },

    // B6: suggested questions for the Query surface, derived from the brain (the
    // most recent entities) plus evergreen prompts, instead of a static sample.
    // Uses only derived entity handles, never raw fields. Always returns the
    // evergreen prompts so an empty brain still has chips.
    async suggestedQuestions(
      req: ApiRequest<GetBrainSuggestionsSchema>,
    ): Promise<ApiResponse<GetBrainSuggestionsSchema>> {
      const entities = await prisma.derivedEntity.findMany({
        where: { workspaceId: req.workspaceId, supersededAt: null },
        select: { entityKey: true },
        orderBy: { createdAt: "desc" },
        take: 2,
      });
      const derived = entities.map((e) => `What do we know about ${e.entityKey}?`);
      // Kept in sync with the FE pre-load placeholder FALLBACK_SUGGESTIONS in
      // BrainPage.tsx; if you change one, change both. This list is the source of
      // truth once the FE calls listBrainSuggestions.
      const evergreen = [
        "What changed this week?",
        "What is our refund policy?",
        "What did we agree at the last review?",
      ];
      // Derived first, then evergreen; dedupe; cap at four.
      const suggestions = Array.from(new Set([...derived, ...evergreen])).slice(0, 4);
      return { ok: true, data: { suggestions } };
    },
  };
}
