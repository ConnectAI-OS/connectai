// Proposals controller (F7). POST /proposals/:id/decision -> decideProposal.
//
// workspaceId + userId are bound from the verified session (the auth hook
// stashed them on the ApiRequest, SR-1), NEVER from the request body. The body
// carries only { decision, editedPayload? }. The controller maps the
// application-layer AppResult to the transport ApiResponse.

import type { PrismaClient } from "@cobrain/database";
import type { ApiRequest, ApiResponse } from "../transport/types.js";
import { appErr } from "../transport/result.js";
import {
  decideProposal,
  type Decision,
} from "../application/approval/decide.js";
import type { ConnectorActPort } from "../application/approval/resume.js";
import type { PostProposalDecisionSchema } from "../openapi/registry.js";

export function createProposalsController(
  prisma: PrismaClient,
  actPort: ConnectorActPort,
) {
  return {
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
