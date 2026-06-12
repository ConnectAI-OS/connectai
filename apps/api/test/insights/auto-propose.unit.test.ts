// Unit: runProposePass (CON-27 LoopOrchestrator propose stage). Pure mocks, no DB.
// Proves: insights without proposals get auto-drafted; insights with proposals are
// skipped; P2002 race is handled; no READY connection skips the whole workspace.

import { describe, expect, it, vi } from 'vitest';
import { runProposePass } from '../../src/application/insights/auto-propose.js';

type DeepPartial<T> = { [P in keyof T]?: DeepPartial<T[P]> };

function makePrisma(overrides: DeepPartial<ReturnType<typeof basePrisma>> = {}) {
  const base = basePrisma();
  return { ...base, ...overrides } as unknown as ReturnType<typeof basePrisma>;
}

function basePrisma() {
  return {
    providerAccount: {
      findFirst: vi.fn().mockResolvedValue({
        externalAccountId: 'owner@example.test',
      }),
    },
    connection: {
      findFirst: vi.fn().mockResolvedValue({ id: 'conn-1' }),
    },
    insight: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    brainFact: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    proposedAction: {
      create: vi.fn().mockResolvedValue({ id: 'pa-1' }),
    },
  };
}

const STUB_LLM = vi.fn().mockResolvedValue({ ok: false, error: { code: 'STUB' } });

describe('runProposePass', () => {
  it('returns zeros when there are no actionable insights', async () => {
    const prisma = makePrisma();
    const result = await runProposePass({
      workspaceId: 'ws-1',
      deps: { prisma: prisma as never, dispatchLLM: STUB_LLM },
    });
    expect(result).toEqual({ proposed: 0, skippedNoConnection: 0, skippedAlreadyProposed: 0 });
    expect(prisma.proposedAction.create).not.toHaveBeenCalled();
  });

  it('creates a ProposedAction for each insight without a proposal', async () => {
    const insights = [
      { id: 'ins-1', insightType: 'unanswered_email', rationale: 'Thread A awaits reply.' },
      { id: 'ins-2', insightType: 'unanswered_email', rationale: 'Thread B awaits reply.' },
    ];
    const prisma = makePrisma({
      insight: { findMany: vi.fn().mockResolvedValue(insights) },
    });

    const result = await runProposePass({
      workspaceId: 'ws-1',
      deps: { prisma: prisma as never, dispatchLLM: STUB_LLM },
    });

    expect(result.proposed).toBe(2);
    expect(result.skippedAlreadyProposed).toBe(0);
    expect(prisma.proposedAction.create).toHaveBeenCalledTimes(2);

    const firstCall = (prisma.proposedAction.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(firstCall.data.insightId).toBe('ins-1');
    expect(firstCall.data.actionType).toBe('draft_and_send_email');
    expect(firstCall.data.draftPayload.to).toEqual(['owner@example.test']);
    expect(typeof firstCall.data.draftPayload.body).toBe('string');
    expect(firstCall.data.draftPayload.body.length).toBeGreaterThan(0);
  });

  it('skips the whole workspace when there is no READY Gmail connection', async () => {
    const prisma = makePrisma({
      providerAccount: { findFirst: vi.fn().mockResolvedValue(null) },
    });

    const result = await runProposePass({
      workspaceId: 'ws-1',
      deps: { prisma: prisma as never, dispatchLLM: STUB_LLM },
    });

    expect(result).toEqual({ proposed: 0, skippedNoConnection: 1, skippedAlreadyProposed: 0 });
    expect(prisma.proposedAction.create).not.toHaveBeenCalled();
  });

  it('counts a P2002 unique violation as skippedAlreadyProposed (race)', async () => {
    const p2002 = Object.assign(new Error('unique'), { code: 'P2002' });
    const insights = [
      { id: 'ins-1', insightType: 'unanswered_email', rationale: 'Thread A.' },
    ];
    const prisma = makePrisma({
      insight: { findMany: vi.fn().mockResolvedValue(insights) },
      proposedAction: { create: vi.fn().mockRejectedValue(p2002) },
    });

    const result = await runProposePass({
      workspaceId: 'ws-1',
      deps: { prisma: prisma as never, dispatchLLM: STUB_LLM },
    });

    expect(result.proposed).toBe(0);
    expect(result.skippedAlreadyProposed).toBe(1);
  });
});
