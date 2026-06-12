// Insights controller (M5b). The read surface over the M4 read-only Insight
// rows, plus the founder-triggered draft-from-insight affordance.
//
// THE PENDING-PROPOSAL SOURCE (resolved decision; M5 doc "Risks / open
// questions" -> "The pending-proposal source"):
//
//   M4 insights are READ-ONLY (run-insight-pass.ts writes NO ProposedAction).
//   For the take-action feed to have a real proposal to approve, the founder
//   triggers a draft from an actionable insight card. POST /insights/:id/draft
//   creates a PENDING `draft_and_send_email` ProposedAction PAIRED to that
//   insight (ProposedAction.insightId is unique + required), reusing the
//   gmail-live draft-reply shape (a { to, subject, body } draftPayload). The
//   resulting PENDING proposal then renders as a ProposalCard the founder
//   approves with one tap via the UNCHANGED POST /proposals/:id/decision path.
//
//   This keeps the founder-at-the-edge invariant (nothing sends without the
//   one-tap approval) and is AGENT-NATIVE: the loop could also call this route
//   (it is an api path, not a UI-only mutation). UI/agent parity holds.
//
// HOW THE draftPayload IS COMPOSED WITHOUT A RAW BODY (database.md, BINDING):
//   The draft body is a SHORT DETERMINISTIC reply seeded from the insight's
//   DERIVED rationale + a generic acknowledgement. It is NOT a raw provider body
//   and does NOT quote the inbound message (we never stored it). The recipient is
//   ALWAYS the owner's OWN connected mailbox (resolved server-side from the READY
//   ProviderAccount, never from input, never crossing to the SPA), mirroring the
//   gmail-live draft-reply.ts self-send so an approve drives a safe real send.
//   At act time resume.ts redacts the body to a sentinel before the ledger hash
//   (database.md section 4): the raw body is never durably stored.
//
//   FALLBACK (documented per the brief): we do not call a connector compose
//   capability (none is exposed at the api layer); the draftPayload is seeded
//   from the insight's derived rationale + the breadcrumb. Still no raw body.
//
// TENANCY (SR-1 + SR-2 default-deny): workspaceId is the session-bound tenant the
// auth hook resolved (never input). Every query carries an explicit
// workspaceId-scoped where.
//
// PRIVACY (BINDING, database.md): the list returns DERIVED text only (the
// deterministic observation/rationale, confidence, type, breadcrumb,
// relatedEntityId, timestamps). The draftSummary is a DERIVED one-line summary,
// never a raw body. No sender name / subject / address ever crosses to the SPA.

import type { PrismaClient } from '@connectai/database';
import { ProposedActionState } from '@connectai/database';
import { dispatchLLMCall } from '@connectai/inference';
import type { ApiRequest, ApiResponse } from '../transport/types.js';
import type {
  GetInsightsSchema,
  PostInsightDismissSchema,
  PostInsightDraftSchema,
} from '../openapi/registry.js';
import { loadDraftPreferences } from '../application/learning/read-preferences.js';
import {
  composeOwnerVoiceReply,
  type DraftComposeLLM,
} from '../application/learning/compose-draft.js';

// The insight types that get a "Draft a reply" affordance in the feed. An
// unanswered_email is the MVP-0 deterministic detector that maps to a reply draft;
// a content_proposal is the S4 governed-raw grounded nudge (also actionable via the
// same draft_and_send_email flow). A quiet_thread is read-only context.
const ACTIONABLE_INSIGHT_TYPES = new Set(['unanswered_email', 'content_proposal']);

// A SHORT derived reply subject. No raw subject is ever quoted (we never stored
// it); this is a generic acknowledgement line.
const DRAFT_SUBJECT = 'Following up on your message';

function isActionable(insightType: string): boolean {
  return ACTIONABLE_INSIGHT_TYPES.has(insightType);
}

/**
 * FIX-4: detect a Prisma unique-constraint violation (P2002) without importing
 * the error class (robust across the generated client's error-shape). The
 * PrismaClientKnownRequestError carries a string `code` field.
 */
function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P2002'
  );
}

/** A DERIVED one-line summary of a drafted action for the feed (NEVER a raw body). */
function draftSummaryFor(actionType: string): string {
  if (actionType === 'draft_and_send_email') {
    return 'A short reply drafted from this insight, ready for your approval.';
  }
  return 'A drafted action, ready for your approval.';
}

/**
 * Compose the SHORT derived reply body from the insight's derived rationale (CON-28).
 * The owner-voice LLM generator writes a short reply in the owner's own voice, with
 * the workspace's learned PREFERENCE facts injected as the owner's style; the CON-4
 * deterministic template (applyDraftPreferences over baseDraftReplyBody) remains the
 * FLOOR / FALLBACK on any LLM failure or gate violation, so the draft surface never
 * strands on a brain hiccup. With nothing learned yet the draft is the neutral
 * acknowledgement; once the owner has taught a preference, the next draft of this
 * type measurably shifts in that direction. No raw provider body, no quoted inbound
 * text (faithfulness + redaction discipline, database.md). The founder still edits it
 * before approving if they want, and that edit feeds the next round of learning.
 */
async function composeDerivedReply(
  prisma: PrismaClient,
  dispatchLLM: DraftComposeLLM,
  workspaceId: string,
  rationale: string,
): Promise<string> {
  const prefs = await loadDraftPreferences(prisma, workspaceId);
  return composeOwnerVoiceReply({ dispatchLLM, workspaceId, rationale, prefs });
}

/**
 * Test seam (mirrors the query runtime-deps / dispatch-llm __set*ForTests idiom):
 * a process-wide override for the owner-voice draft dispatchLLM, resolved LAZILY
 * per request so a full-app integration test built via buildServer (which
 * constructs the controller with the production default) can still force the draft
 * path hermetic. null = use the production chokepoint. Never set in production.
 */
let __testDispatchLLM: DraftComposeLLM | null = null;
export function __setInsightsDispatchLLMForTests(fn: DraftComposeLLM | null): void {
  __testDispatchLLM = fn;
}

/**
 * `dispatchLLM` is injected (defaults to the production dispatchLLMCall chokepoint)
 * so the owner-voice draft path is hermetically testable without Ollama / the gateway.
 * When no explicit dispatcher is passed, the test override (if any) is resolved at
 * request time before falling back to the production chokepoint.
 */
export function createInsightsController(prisma: PrismaClient, dispatchLLM?: DraftComposeLLM) {
  const resolveDispatchLLM = (): DraftComposeLLM => dispatchLLM ?? __testDispatchLLM ?? dispatchLLMCall;
  return {
    async list(req: ApiRequest<GetInsightsSchema>): Promise<ApiResponse<GetInsightsSchema>> {
      const status = req.query.status ?? 'open';
      const rows = await prisma.insight.findMany({
        where: {
          workspaceId: req.workspaceId,
          ...(status === 'open' ? { dismissedAt: null } : {}),
        },
        select: {
          id: true,
          insightType: true,
          observation: true,
          rationale: true,
          confidence: true,
          relatedEntityId: true,
          createdAt: true,
          dismissedAt: true,
          citationSummary: { select: { breadcrumbs: true } },
          proposedAction: { select: { id: true, state: true } },
        },
        orderBy: [{ confidence: 'desc' }, { createdAt: 'desc' }],
      });

      return {
        ok: true,
        data: {
          insights: rows.map((r) => ({
            id: r.id,
            insightType: r.insightType,
            observation: r.observation,
            rationale: r.rationale,
            confidence: r.confidence,
            // The Insight row carries provenance via its citationSummary's
            // breadcrumbs (the re-fetch handle). No raw field.
            breadcrumb: r.citationSummary?.breadcrumbs ?? null,
            relatedEntityId: r.relatedEntityId ?? null,
            createdAt: r.createdAt.toISOString(),
            dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
            actionable: isActionable(r.insightType),
            hasPendingProposal: r.proposedAction?.state === ProposedActionState.PENDING,
          })),
        },
      };
    },

    async dismiss(
      req: ApiRequest<PostInsightDismissSchema>,
    ): Promise<ApiResponse<PostInsightDismissSchema>> {
      // Scoped update: confirm the insight is in THIS workspace before flagging.
      const existing = await prisma.insight.findFirst({
        where: { id: req.params.id, workspaceId: req.workspaceId },
        select: { id: true },
      });
      if (!existing) {
        return {
          ok: false,
          error: {
            code: 'not_found',
            message: 'No such insight in this workspace.',
            statusHint: 404,
          },
        };
      }
      // SR-2 default-deny: an unscoped update `where: { id }` trips the tenancy
      // backstop. updateMany with a workspaceId-scoped where keeps the row bound
      // to the active workspace (the findFirst above already proved it exists).
      const now = new Date();
      await prisma.insight.updateMany({
        where: { id: existing.id, workspaceId: req.workspaceId },
        data: { dismissedAt: now },
      });
      return {
        ok: true,
        data: { id: existing.id, dismissedAt: now.toISOString() },
      };
    },

    async draft(
      req: ApiRequest<PostInsightDraftSchema>,
    ): Promise<ApiResponse<PostInsightDraftSchema>> {
      // 1. Resolve the ACTIONABLE insight in this workspace.
      const insight = await prisma.insight.findFirst({
        where: { id: req.params.id, workspaceId: req.workspaceId },
        select: {
          id: true,
          insightType: true,
          rationale: true,
          proposedAction: { select: { id: true, state: true } },
        },
      });
      if (!insight || !isActionable(insight.insightType)) {
        return {
          ok: false,
          error: {
            code: 'not_found',
            message: 'No such actionable insight in this workspace.',
            statusHint: 404,
          },
        };
      }

      // 2. Idempotent: a proposal is already paired to this insight (insightId is
      // unique). Return it rather than failing the unique constraint.
      if (insight.proposedAction) {
        return {
          ok: true,
          data: {
            proposedActionId: insight.proposedAction.id,
            insightId: insight.id,
            state: insight.proposedAction.state,
            draftSummary: draftSummaryFor('draft_and_send_email'),
            created: false,
          },
        };
      }

      // 3. Resolve the brain-side gmail Connection the act port targets, and the
      // owner's OWN mailbox address from a READY ProviderAccount (the recipient,
      // server-resolved, never input, never returned to the SPA).
      const account = await prisma.providerAccount.findFirst({
        where: {
          workspaceId: req.workspaceId,
          provider: 'GMAIL',
          kind: 'GMAIL_MAILBOX',
          status: 'READY',
        },
        select: { externalAccountId: true },
        orderBy: { createdAt: 'desc' },
      });
      const brainConnection = await prisma.connection.findFirst({
        where: {
          workspaceId: req.workspaceId,
          connectorType: { key: { contains: 'gmail', mode: 'insensitive' } },
        },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });
      if (!account || !brainConnection) {
        return {
          ok: false,
          error: {
            code: 'connection_unavailable',
            message:
              'No READY Gmail connection is available to draft a reply. Connect Gmail first.',
            statusHint: 409,
          },
        };
      }

      // 4. Create the PENDING proposal. The draftPayload is a SHORT DERIVED reply
      // to the owner's own mailbox (no raw body; see file header). The connector
      // act path redacts the body to a sentinel before the ledger hash.
      //
      // FIX-4 (idempotency, race-safe): the step-2 findFirst-then-create is a
      // TOCTOU window: two concurrent calls both pass the guard and the second
      // hits the unique `insightId` constraint (P2002). Catch that, re-read the
      // winning proposal, and collapse to the idempotent created:false path. The
      // documented idempotency guarantee then holds under concurrency.
      try {
        const proposal = await prisma.proposedAction.create({
          data: {
            insightId: insight.id,
            workspaceId: req.workspaceId,
            connectionId: brainConnection.id,
            actionType: 'draft_and_send_email',
            state: ProposedActionState.PENDING,
            draftPayload: {
              to: [account.externalAccountId],
              subject: DRAFT_SUBJECT,
              body: await composeDerivedReply(
                prisma,
                resolveDispatchLLM(),
                req.workspaceId,
                insight.rationale,
              ),
            },
          },
          select: { id: true, state: true },
        });

        return {
          ok: true,
          data: {
            proposedActionId: proposal.id,
            insightId: insight.id,
            state: proposal.state,
            draftSummary: draftSummaryFor('draft_and_send_email'),
            created: true,
          },
        };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        // A concurrent call won the create; re-read its proposal (workspace-scoped
        // for the SR-2 tenancy backstop) and return it as the idempotent no-op.
        const existing = await prisma.proposedAction.findFirst({
          where: { insightId: insight.id, workspaceId: req.workspaceId },
          select: { id: true, state: true },
        });
        if (!existing) {
          // Extremely unlikely (the unique row must exist if P2002 fired), but
          // fail honestly rather than fabricate.
          return {
            ok: false,
            error: {
              code: 'conflict',
              message: 'A proposal for this insight is being created; retry.',
              statusHint: 409,
            },
          };
        }
        return {
          ok: true,
          data: {
            proposedActionId: existing.id,
            insightId: insight.id,
            state: existing.state,
            draftSummary: draftSummaryFor('draft_and_send_email'),
            created: false,
          },
        };
      }
    },
  };
}
