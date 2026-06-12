// Proposals controller (F7). POST /proposals/:id/decision -> decideProposal.
//
// workspaceId + userId are bound from the verified session (the auth hook
// stashed them on the ApiRequest, SR-1), NEVER from the request body. The body
// carries only { decision, editedPayload? }. The controller maps the
// application-layer AppResult to the transport ApiResponse.

import type { PrismaClient } from "@connectai/database";
import { ProposedActionState } from "@connectai/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { appErr } from "../transport/result.js";
import {
  decideProposal,
  type Decision,
} from "../application/approval/decide.js";
import type { ConnectorActPort } from "../application/approval/resume.js";
import { loadDraftPreferences } from "../application/learning/read-preferences.js";
import { activePreferenceKeys } from "../application/learning/learned-preference-view.js";
import type {
  GetProposalsSchema,
  PostProposalDecisionSchema,
} from "../openapi/registry.js";

// A DERIVED one-line summary of a drafted action for the feed (NEVER a raw body,
// database.md section 4). actionType-keyed; the redacted send body is composed /
// re-fetched by the connector at act time, never surfaced here.
function draftSummaryFor(actionType: string): string {
  if (actionType === "draft_and_send_email") {
    return "A short reply drafted from an insight, ready for your approval.";
  }
  if (actionType === "create_or_update_calendar_event") {
    return "A calendar event drafted from an insight, ready for your approval.";
  }
  return "A drafted action, ready for your approval.";
}

/**
 * The editable fields the founder may tweak on EDIT, projected from the
 * draftPayload to ONLY non-raw derived fields. For draft_and_send_email we expose
 * { subject, body } (the derived reply the founder may rewrite). The recipient
 * (`to`) is DELIBERATELY excluded: it is the owner's own mailbox, resolved
 * server-side, never editable from the SPA (no arbitrary-recipient send), and the
 * subject/body are derived text, never a raw provider body.
 */
function editableDraftFrom(actionType: string, draftPayload: unknown): unknown {
  if (actionType !== "draft_and_send_email") return {};
  const p = (draftPayload ?? {}) as Record<string, unknown>;
  return {
    subject: typeof p["subject"] === "string" ? p["subject"] : "",
    body: typeof p["body"] === "string" ? p["body"] : "",
  };
}

export function createProposalsController(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
) {
  return {
    async list(
      req: ApiRequest<GetProposalsSchema>,
    ): Promise<ApiResponse<GetProposalsSchema>> {
      const status = req.query.status ?? ProposedActionState.PENDING;
      const rows = await prisma.proposedAction.findMany({
        where: { workspaceId: req.workspaceId, state: status },
        select: {
          id: true,
          actionType: true,
          insightId: true,
          draftPayload: true,
          createdAt: true,
          state: true,
        },
        orderBy: { createdAt: "desc" },
      });

      // CON-29: a draft_and_send_email proposal is composed over the owner's learned
      // email-reply preferences (CON-4). Surface WHICH learned preferences shaped the
      // current draft as `personalizedBy` so the feed card can show a "Learned from
      // your edit" chip. Empty when nothing is learned (the draft is the base, no
      // chip). One workspace-scoped read, only when an email proposal is present.
      const hasEmailProposal = rows.some(
        (r) => r.actionType === "draft_and_send_email",
      );
      const personalizedBy = hasEmailProposal
        ? activePreferenceKeys(
            await loadDraftPreferences(prisma, req.workspaceId),
          )
        : [];

      return {
        ok: true,
        data: {
          proposals: rows.map((r) => ({
            id: r.id,
            actionType: r.actionType,
            insightId: r.insightId ?? null,
            draftSummary: draftSummaryFor(r.actionType),
            editableDraft: editableDraftFrom(r.actionType, r.draftPayload),
            personalizedBy:
              r.actionType === "draft_and_send_email" ? personalizedBy : [],
            createdAt: r.createdAt.toISOString(),
            state: r.state,
          })),
        },
      };
    },

    async decide(
      req: ApiRequest<PostProposalDecisionSchema>,
    ): Promise<ApiResponse<PostProposalDecisionSchema>> {
      const result = await decideProposal(prisma, actPort, {
        proposedActionId: req.params.id,
        decision: req.body.decision as Decision,
        editedPayload: req.body.editedPayload,
        // SR-1: session-bound, never from the body.
        userId: req.userId,
        workspaceId: req.workspaceId,
      });

      if (!result.ok) {
        return appErr(result.error);
      }

      return {
        ok: true,
        data: {
          proposedActionId: result.data.proposedActionId,
          state: result.data.state,
          ledgerEntryId: result.data.ledgerEntryId,
          noop: result.data.noop,
        },
      };
    },
  };
}
