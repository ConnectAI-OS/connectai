import { describe, expect, it } from 'vitest';
import { buildGoldenSet } from './golden-set.js';
import type { FixtureBrain } from './fixture-brain.js';
import {
  buildProofPrompt,
  buildStripeProofCases,
  validateProofAnswer,
  type ProofAnswer,
} from '../../../../scripts/dev/stripe-query-proof.js';

function syntheticFixture(): FixtureBrain {
  return {
    acme: {
      workspaceId: 'ws-acme',
      gmailConnectionId: 'g',
      calendarConnectionId: 'c',
      stripeConnectionId: 's',
      shippingChunkId: 'ACME_SHIP',
      offsiteGmailChunkId: 'ACME_OFF_G',
      offsiteCalendarChunkId: 'ACME_OFF_C',
      dealEntityId: 'ACME_DEAL_E',
      dealClosedFactId: 'ACME_DEAL_CLOSED',
      dealOpenFactId: 'ACME_DEAL_OPEN',
      personEntityId: 'ACME_PERSON',
      refundPolicyId: 'ACME_POLICY',
      offsiteCalendarFactId: 'ACME_OFF_FACT',
      stripeRevenueChunkId: 'ACME_STRIPE_REV',
    },
    globex: {
      workspaceId: 'ws-globex',
      gmailConnectionId: 'g2',
      calendarConnectionId: 'c2',
      stripeConnectionId: 's2',
      shippingChunkId: 'GBX_SHIP',
      refundPolicyId: 'GBX_POLICY',
      histEntityId: 'GBX_HE',
      histClosedFactId: 'GBX_HCLOSED',
      histOpenFactId: 'GBX_HOPEN',
      edgeEntityId: 'GBX_EDGE',
      edgeLinkedEntityId: 'GBX_EDGE_L',
      staleLeadEntityId: 'GBX_LEAD',
      staleLeadFactId: 'GBX_LEAD_FACT',
    },
    dealTransitionAt: new Date('2026-05-01T00:00:00Z'),
    beforeTransition: new Date('2026-04-15T00:00:00Z'),
  };
}

describe('Stripe Ollama proof fixtures', () => {
  it('defines Stripe-only and mixed-source proof cases over derived mock records', () => {
    const cases = buildStripeProofCases();

    expect(cases.map((c) => c.name)).toEqual(['stripe-only-query-proof', 'mixed-data-query-proof']);
    expect(cases[0]?.evidence.map((r) => r.provider)).toEqual(['STRIPE']);
    expect(new Set(cases[1]?.evidence.map((r) => r.provider))).toEqual(
      new Set(['STRIPE', 'GMAIL', 'GOOGLE_CALENDAR']),
    );
    for (const proofCase of cases) {
      for (const record of proofCase.evidence) {
        expect(record.derived).not.toMatch(/@|customer_name|customer_email|receipt_url/i);
      }
    }
  });

  it('validates the provider citations required for a mixed Stripe proof', () => {
    const proofCase = buildStripeProofCases()[1]!;
    const answer: ProofAnswer = {
      answer:
        'Stripe shows a failed payment and at-risk churn signal, while email and calendar show the Q3 board offsite follow-up.',
      citations: [
        { provider: 'STRIPE', externalId: 'stripe-invoice-retention-risk' },
        { provider: 'GMAIL', externalId: 'acme-thread-offsite' },
        { provider: 'GOOGLE_CALENDAR', externalId: 'acme-event-offsite' },
      ],
    };

    expect(validateProofAnswer(proofCase, answer)).toEqual([]);
  });

  it('rejects a mixed Stripe proof missing existing mocked connector citations', () => {
    const proofCase = buildStripeProofCases()[1]!;
    const answer: ProofAnswer = {
      answer: 'Stripe shows failed payment and churn risk.',
      citations: [{ provider: 'STRIPE', externalId: 'stripe-invoice-retention-risk' }],
    };

    expect(validateProofAnswer(proofCase, answer)).toContain('missing citation for provider GMAIL');
    expect(validateProofAnswer(proofCase, answer)).toContain(
      'missing citation for provider GOOGLE_CALENDAR',
    );
  });

  it('prints every required citation pair in the mixed proof prompt', () => {
    const proofCase = buildStripeProofCases()[1]!;
    const prompt = buildProofPrompt(proofCase);

    expect(prompt).toContain(
      '{ "provider": "STRIPE", "externalId": "stripe-invoice-retention-risk" }',
    );
    expect(prompt).toContain('{ "provider": "GMAIL", "externalId": "acme-thread-offsite" }');
    expect(prompt).toContain(
      '{ "provider": "GOOGLE_CALENDAR", "externalId": "acme-event-offsite" }',
    );
  });

  it('adds a golden-set row for Stripe plus existing mocked source retrieval', () => {
    const rows = buildGoldenSet(syntheticFixture());
    const row = rows.find((r) => r.id === 'stripe-payment-mixed-positive-0');

    expect(row).toBeDefined();
    expect(row?.expectedTools[0]).toEqual({
      name: 'semantic_search',
      args: {
        query: 'Stripe revenue risk and Q3 board offsite planning',
        topK: 10,
      },
    });
    expect(row?.expectedMembership).toEqual(['ACME_STRIPE_REV', 'ACME_OFF_G', 'ACME_OFF_C']);
  });
});
