// Proposals controller (F7). POST /proposals/:id/decision -> decideProposal.
//
// workspaceId + userId are bound from the verified session (the auth hook
// stashed them on the ApiRequest, SR-1), NEVER from the request body. The body
// carries only { decision, editedPayload? }. The controller maps the
// application-layer AppResult to the transport ApiResponse.

import type { PrismaClient } from "@connectai/database";
import { ProposedActionState } from "@connectai/database";
import {
  getToolMetadata,
  type EditableFieldDescriptor,
} from "@connectai/tool-bus";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { appErr } from "../transport/result.js";
import {
  decideProposal,
  type Decision,
} from "../application/approval/decide.js";
import type { ConnectorActPort } from "../application/approval/resume.js";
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
 * The editable VALUES the founder may tweak on EDIT, projected from the
 * draftPayload to ONLY the action's declared editable fields (A1). The editable
 * surface is declared once on the tool (`editableDraft` in the tool-bus) and is
 * a strict, PII-free subset of `inputSchema`: e.g. { subject, body } for email,
 * { operation, title, startTime, endTime, description } for calendar. Recipients
 * (`to`) and attendee addresses are DELIBERATELY excluded (server-resolved / PII;
 * merged back from the stored draft on EDIT, see decide.ts). An action with no
 * descriptor returns {} (Approve-only). Every projected value is derived text or
 * a scheduling scalar, never a raw provider body.
 */
function editableDraftFrom(
  actionType: string,
  draftPayload: unknown,
): Record<string, unknown> {
  const fields = getToolMetadata(actionType)?.editableDraft?.fields;
  if (!fields) return {};
  const p = (draftPayload ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    out[f.key] = f.key in p ? p[f.key] : defaultForField(f);
  }
  return out;
}

/**
 * Empty default for an editable field absent from the draft, by control type.
 * NOTE: this is a DISPLAY-only default so the FE composer renders a non-empty
 * control (e.g. the first enum option). It is NOT a server-set value: the EDIT
 * merge (decide.ts) only overlays a key the client actually changed, so a
 * round-tripped default never becomes an intentional server-side edit.
 */
function defaultForField(f: EditableFieldDescriptor): unknown {
  if (f.control === "enum") return f.enumOptions?.[0] ?? "";
  return "";
}

// The wire shape of one editable-field descriptor: a mutable projection of the
// (readonly) tool-bus EditableFieldDescriptor. Derived from the source type via
// Pick so adding a field to EditableFieldDescriptor surfaces here at compile time
// rather than silently dropping out of the projection (review-82).
type EditableFieldWire = {
  -readonly [K in keyof Pick<
    EditableFieldDescriptor,
    "key" | "label" | "control" | "multiline"
  >]: EditableFieldDescriptor[K];
} & { enumOptions?: string[] };

/**
 * The static editable-field SHAPE the FE renderer registry uses to render a
 * composer generically and to degrade for an unknown action (A1). Travels with
 * `editableDraft` (the VALUES): the FE renders one control per descriptor bound
 * to `editableDraft[key]`. null => no editable surface (Approve-only). Carries
 * field metadata only (key, label, control), never data.
 */
function editableSchemaFor(actionType: string): EditableFieldWire[] | null {
  const fields = getToolMetadata(actionType)?.editableDraft?.fields;
  if (!fields) return null;
  // Map to fresh mutable objects (the tool-bus descriptors are readonly; the
  // OpenAPI response type is mutable). Spread the descriptor so a future field
  // carries through, then re-copy enumOptions to a mutable array.
  return fields.map((f) => ({
    key: f.key,
    label: f.label,
    control: f.control,
    ...(f.multiline !== undefined ? { multiline: f.multiline } : {}),
    ...(f.enumOptions ? { enumOptions: [...f.enumOptions] } : {}),
  }));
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
      return {
        ok: true,
        data: {
          proposals: rows.map((r) => ({
            id: r.id,
            actionType: r.actionType,
            insightId: r.insightId ?? null,
            draftSummary: draftSummaryFor(r.actionType),
            editableDraft: editableDraftFrom(r.actionType, r.draftPayload),
            editableSchema: editableSchemaFor(r.actionType),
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
