// Policies controller (M10, AC-5 / AC-7). GET /policies (the confirmation queue +
// confirmed list) and POST /policies/:id/decision (the learning thread: confirm /
// edit / reject a derived draft).
//
// workspaceId is bound from the verified session (the auth hook stashed it on the
// ApiRequest, SR-1), NEVER from the request body. The decision body carries only
// { decision, editedStatement? }. The controller maps the application-layer
// AppResult to the transport ApiResponse.
//
// PRIVACY (database.md): the payload is DERIVED text only (title + statement) +
// the breadcrumb. No raw body / subject / name / address.
//
// No em dashes (CLAUDE.md).

import { BrainStatus, type PrismaClient, type Prisma } from "@connectai/database";
import { categoryFromKey } from "../application/brain/procedure-category.js";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { appErr } from "../transport/result.js";
import {
  decidePolicy,
  type PolicyDecision,
} from "../application/services/policy/decide-policy.js";
import type {
  GetPoliciesSchema,
  PostPolicyDecisionSchema,
} from "../openapi/registry.js";

export function createPoliciesController(prisma: PrismaClient) {
  return {
    async list(
      req: ApiRequest<GetPoliciesSchema>,
    ): Promise<ApiResponse<GetPoliciesSchema>> {
      const status = req.query.status ?? "proposed";
      // proposed = the confirmation queue (current PROPOSED drafts); current = the
      // confirmed authoritative versions (current APPROVED); all = every current row.
      const where: Prisma.ProceduralRecordWhereInput = {
        workspaceId: req.workspaceId,
        ...(status === "proposed"
          ? { isCurrent: true, status: BrainStatus.PROPOSED }
          : status === "current"
            ? { isCurrent: true, status: BrainStatus.APPROVED }
            : { isCurrent: true }),
      };
      const rows = await prisma.proceduralRecord.findMany({
        where,
        select: {
          id: true,
          procedureKey: true,
          title: true,
          statement: true,
          category: true,
          status: true,
          isCurrent: true,
          validFrom: true,
          breadcrumb: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      });
      return {
        ok: true,
        data: {
          policies: rows.map((r) => ({
            id: r.id,
            procedureKey: r.procedureKey,
            title: r.title,
            statement: r.statement,
            // B3: the first-class category; derive from the key for pre-B3 rows
            // (no backfill needed) so the FE can group without parsing prefixes.
            category: r.category ?? categoryFromKey(r.procedureKey),
            status: r.status,
            isCurrent: r.isCurrent,
            validFrom: r.validFrom ? r.validFrom.toISOString() : null,
            breadcrumb: r.breadcrumb,
            createdAt: r.createdAt.toISOString(),
          })),
        },
      };
    },

    async decide(
      req: ApiRequest<PostPolicyDecisionSchema>,
    ): Promise<ApiResponse<PostPolicyDecisionSchema>> {
      const result = await decidePolicy(prisma, {
        procedureId: req.params.id,
        decision: req.body.decision as PolicyDecision,
        ...(req.body.editedStatement !== undefined
          ? { editedStatement: req.body.editedStatement }
          : {}),
        // SR-1: session-bound, never from the body.
        workspaceId: req.workspaceId,
      });

      if (!result.ok) {
        return appErr(result.error);
      }

      return {
        ok: true,
        data: {
          procedureId: result.data.procedureId,
          currentId: result.data.currentId,
          status: result.data.status,
          procedureKey: result.data.procedureKey,
          title: result.data.title,
          statement: result.data.statement,
        },
      };
    },
  };
}
