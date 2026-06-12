// auto-propose (CON-27 LoopOrchestrator propose stage). The durable propose pass:
// find every ACTIONABLE insight in a workspace that does not yet have a ProposedAction
// and create a PENDING draft_and_send_email proposal for it. Runs as a pg-boss job
// chained after the insight.pass so a new unanswered-email card gets a draft proposal
// without requiring the founder to tap "Draft a reply" in the feed.
//
// The batch mirrors the single-insight path in insights.controller.ts
// (POST /insights/:id/draft) and reuses the SAME draft composition path
// (composeOwnerVoiceReply via dispatchLLM, with the deterministic floor fallback),
// so a loop-driven proposal and a founder-triggered proposal are identical in shape
// and both satisfy the CON-4 success criterion.
//
// IDEMPOTENCY: the ProposedAction.insightId is unique (schema enforced). A race or
// duplicate propose.pass job for the same workspace hits the unique constraint; the
// pass catches P2002 per insight and skips, so a retry never duplicates a card.
//
// TENANCY (SR-1 + SR-2 default-deny): workspaceId comes from the job payload (the
// pg-boss job), not user input. Every query carries an explicit workspaceId predicate.
//
// PRIVACY (BINDING, database.md): no raw provider body is read or stored. The
// draftPayload.body is a SHORT DERIVED reply (composeOwnerVoiceReply) seeded from the
// insight's DERIVED rationale. The recipient is the owner's OWN mailbox, server-resolved
// from a READY ProviderAccount, never taken from input.

import type { PrismaClient } from '@connectai/database';
import { ProposedActionState } from '@connectai/database';
import { dispatchLLMCall } from '@connectai/inference';
import { loadDraftPreferences } from '../learning/read-preferences.js';
import {
  composeOwnerVoiceReply,
  type DraftComposeLLM,
} from '../learning/compose-draft.js';

// The insight types that get an auto-drafted proposal (mirrors ACTIONABLE_INSIGHT_TYPES
// in insights.controller.ts; kept in sync as a string set, no shared dep required).
const AUTO_PROPOSE_TYPES = new Set(['unanswered_email', 'content_proposal']);

const DRAFT_SUBJECT = 'Following up on your message';

export interface ProposePassResult {
  readonly proposed: number;
  readonly skippedNoConnection: number;
  readonly skippedAlreadyProposed: number;
}

export interface RunProposePassArgs {
  readonly workspaceId: string;
  readonly deps: {
    readonly prisma: PrismaClient;
    readonly dispatchLLM?: DraftComposeLLM;
  };
}

/**
 * Run the propose pass for ONE workspace. Finds actionable insights without proposals
 * and creates a PENDING draft_and_send_email ProposedAction for each. Best-effort per
 * insight: a failure on one does not abort the rest.
 */
export async function runProposePass(args: RunProposePassArgs): Promise<ProposePassResult> {
  const { workspaceId, deps } = args;
  const prisma = deps.prisma;
  const dispatchLLM: DraftComposeLLM = deps.dispatchLLM ?? dispatchLLMCall;

  // Resolve the READY Gmail connection + owner mailbox once per workspace pass.
  // If there's no connection there's nothing to propose against.
  const account = await prisma.providerAccount.findFirst({
    where: {
      workspaceId,
      provider: 'GMAIL',
      kind: 'GMAIL_MAILBOX',
      status: 'READY',
    },
    select: { externalAccountId: true },
    orderBy: { createdAt: 'desc' },
  });
  const brainConnection = await prisma.connection.findFirst({
    where: {
      workspaceId,
      connectorType: { key: { contains: 'gmail', mode: 'insensitive' } },
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });

  if (!account || !brainConnection) {
    // No READY Gmail connection -- nothing to auto-propose against.
    return { proposed: 0, skippedNoConnection: 1, skippedAlreadyProposed: 0 };
  }

  // Find actionable, un-dismissed insights without a proposal (workspace-scoped, SR-2).
  const insights = await prisma.insight.findMany({
    where: {
      workspaceId,
      dismissedAt: null,
      insightType: { in: Array.from(AUTO_PROPOSE_TYPES) },
      proposedAction: null,
    },
    select: { id: true, insightType: true, rationale: true },
    orderBy: { createdAt: 'asc' },
  });

  if (insights.length === 0) {
    return { proposed: 0, skippedNoConnection: 0, skippedAlreadyProposed: 0 };
  }

  // Load the workspace's learned preferences once for the whole batch.
  const prefs = await loadDraftPreferences(prisma, workspaceId);

  let proposed = 0;
  let skippedAlreadyProposed = 0;

  for (const insight of insights) {
    try {
      const body = await composeOwnerVoiceReply({
        dispatchLLM,
        workspaceId,
        rationale: insight.rationale,
        prefs,
      });
      await prisma.proposedAction.create({
        data: {
          insightId: insight.id,
          workspaceId,
          connectionId: brainConnection.id,
          actionType: 'draft_and_send_email',
          state: ProposedActionState.PENDING,
          draftPayload: {
            to: [account.externalAccountId],
            subject: DRAFT_SUBJECT,
            body,
          },
        },
        select: { id: true },
      });
      proposed++;
    } catch (e) {
      // P2002 = unique constraint: insight already has a proposal (concurrent race).
      if (isUniqueViolation(e)) {
        skippedAlreadyProposed++;
      } else {
        // Log (no PII) and continue -- best-effort per insight.
        console.warn(
          `[auto-propose] failed for insight ${insight.id} in workspace ${workspaceId}: ` +
            (e instanceof Error ? e.message : String(e)),
        );
      }
    }
  }

  return { proposed, skippedNoConnection: 0, skippedAlreadyProposed };
}

function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P2002'
  );
}
