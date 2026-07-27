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
// PRIVACY (BINDING, database.md section 2): derived entity labels (entityKey is
// the opaque/hashed handle), BrainFact.statement, Summary.summaryText, and
// breadcrumbs only. NO raw body / subject / name / address.

import type { PrismaClient } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { toAppContext } from "../transport/context.js";
import { dispatchQueryTool } from "../application/services/query/tool-bus-binding.js";
import { buildBrainGraph } from "../application/services/graph/brain-graph.js";
import type {
  GetBrainEntitiesSchema,
  GetBrainEntitySchema,
  GetBrainGraphSchema,
  GetBrainSummariesSchema,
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
      return {
        ok: true,
        data: {
          entities: rows.map((r) => ({
            id: r.id,
            // entityKey is the opaque/derived handle (allowed durable), never a
            // raw display name or address.
            label: r.entityKey,
            kind: r.kind,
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
            entity: { id: req.params.id, label: "", kind: "", breadcrumb: null },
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

    async getGraph(
      req: ApiRequest<GetBrainGraphSchema>,
    ): Promise<ApiResponse<GetBrainGraphSchema>> {
      // The service is workspace-scoped on every query (never $queryRaw); labels
      // are derived-only (opaque entityKey / provider·kind / truncated statement).
      const data = await buildBrainGraph(prisma, req.workspaceId, {
        q: req.query.q,
        seed: req.query.seed,
      });
      return { ok: true, data };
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
  };
}
