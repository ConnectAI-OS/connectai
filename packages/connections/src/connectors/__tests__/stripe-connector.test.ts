// Stripe connector contract test: the golden harness plus an offline fixture
// client. No network. GOVERNED-RAW (database rules section 2): the fixture's raw
// customer names, emails, invoice line text, descriptions, cancellation comments,
// and metadata are durably retained, but ONLY on the rawChunks field. They are
// listed in knownForbiddenStrings, so the privacy lint proves they appear NOWHERE
// outside the sanctioned rawChunks carrier (derived, breadcrumb, every other
// field). A dedicated test below proves the raw IS recoverable from rawChunks.

import { err, ok } from '@connectai/result';
import { expect, it } from 'vitest';
import { runConnectorContractTests } from '@connectai/connector-factory/harness';
import { StripeConnector, type StripeClient, type StripeSynthesize } from '../stripe-connector.js';

const RAW_CUSTOMER_NAME = 'Maria Lopez';
const RAW_CUSTOMER_EMAIL = 'maria.lopez@example.com';
const RAW_INVOICE_LINE = 'Enterprise onboarding and custom migration';
const RAW_DESCRIPTION = 'Payment for Maria Lopez annual plan';
const RAW_RECEIPT_URL = 'https://pay.stripe.test/receipts/secret';
const RAW_TAX_ID = 'eu_vat:DE123456789';
const RAW_CANCEL_COMMENT = 'Customer said the migration was delayed';
const RAW_METADATA = 'customer_success_owner=Dana Park';
const CUSTOMER_ID = 'cus_test_123';
const SUBSCRIPTION_ID = 'sub_test_123';

function fixtureClient(): StripeClient {
  return {
    async listPaymentObjects() {
      return ok({
        items: [
          {
            externalId: 'invoice:in_test_123',
            occurredAt: new Date('2026-06-01T12:00:00.000Z'),
            rawText: [
              RAW_CUSTOMER_NAME,
              RAW_CUSTOMER_EMAIL,
              RAW_INVOICE_LINE,
              RAW_DESCRIPTION,
              RAW_RECEIPT_URL,
              RAW_TAX_ID,
              RAW_METADATA,
            ].join('\n'),
            participantHandles: [CUSTOMER_ID, SUBSCRIPTION_ID],
            permalink: 'https://dashboard.stripe.com/test/invoices/in_test_123',
            signals: {
              objectType: 'invoice',
              amountMinor: 125000,
              currency: 'usd',
              status: 'paid',
              billingReason: 'subscription_cycle',
              collectionMethod: 'charge_automatically',
              paid: true,
              attempted: true,
              attemptCount: 1,
              subscriptionStatus: 'active',
              paymentIntentStatus: 'succeeded',
              chargeStatus: 'succeeded',
              payoutStatus: 'unknown',
              livemode: false,
              recurring: true,
              failureSignal: 'none',
              churnSignal: 'none',
            },
          },
          {
            externalId: 'subscription:sub_test_123',
            occurredAt: new Date('2026-06-02T12:00:00.000Z'),
            rawText: `${RAW_CANCEL_COMMENT}\n${RAW_METADATA}`,
            participantHandles: [CUSTOMER_ID, SUBSCRIPTION_ID],
            permalink: 'https://dashboard.stripe.com/test/subscriptions/sub_test_123',
            signals: {
              objectType: 'subscription',
              amountMinor: 125000,
              currency: 'usd',
              status: 'past_due',
              billingReason: 'unknown',
              collectionMethod: 'charge_automatically',
              paid: false,
              attempted: true,
              attemptCount: 2,
              subscriptionStatus: 'past_due',
              paymentIntentStatus: 'requires_payment_method',
              chargeStatus: 'failed',
              payoutStatus: 'unknown',
              livemode: false,
              recurring: true,
              failureSignal: 'failed_payment',
              churnSignal: 'at_risk',
            },
          },
        ],
        nextCursor: '2026-06-02T12:00:00.000Z',
      });
    },
    async probe() {
      return ok('stripe-account');
    },
  };
}

const synthesize: StripeSynthesize = ({ signals }) =>
  `Stripe ${signals.objectType} has status ${signals.status}, amount class ${signals.amountMinor > 100000 ? 'large' : 'standard'}, currency ${signals.currency}, failure signal ${signals.failureSignal}, churn signal ${signals.churnSignal}, and recurring ${signals.recurring ? 'yes' : 'no'}.`;

const knownForbiddenStrings = [
  RAW_CUSTOMER_NAME,
  RAW_CUSTOMER_EMAIL,
  RAW_INVOICE_LINE,
  RAW_DESCRIPTION,
  RAW_RECEIPT_URL,
  RAW_TAX_ID,
  RAW_CANCEL_COMMENT,
  RAW_METADATA,
];

runConnectorContractTests({
  makeConnector: () => new StripeConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: 'stripe', reads: ['payment'], actions: [] },
  reads: [
    {
      name: 'recent payment objects',
      query: {
        kind: 'payment',
        workspaceId: 'w1',
        providerAccountId: 'a1',
        window: { limit: 10 },
      },
      knownForbiddenStrings,
      minRecords: 2,
    },
  ],
  negativePrivacyCases: [
    {
      name: 'customer email leaked into derived',
      records: [
        {
          connectorId: 'stripe',
          kind: 'payment',
          derived: 'Invoice failed for maria.lopez@example.com.',
          breadcrumb: {
            provider: 'STRIPE',
            externalId: 'invoice:in_test_123',
            permalink: 'https://dashboard.stripe.com/test/invoices/in_test_123',
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: 'CONTAINS_EMAIL',
    },
    {
      name: 'invoice line text leaked into derived',
      records: [
        {
          connectorId: 'stripe',
          kind: 'payment',
          derived: `Stripe invoice copied line text: ${RAW_INVOICE_LINE}.`,
          breadcrumb: {
            provider: 'STRIPE',
            externalId: 'invoice:in_test_123',
            permalink: 'https://dashboard.stripe.com/test/invoices/in_test_123',
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: 'VERBATIM_LEAK',
      knownForbiddenStrings: [RAW_INVOICE_LINE],
    },
  ],
});

it('synthesizes Stripe derived from signals, never from raw text', async () => {
  const connector = new StripeConnector({ client: fixtureClient(), synthesize });
  const result = await connector.read({
    kind: 'payment',
    workspaceId: 'w1',
    providerAccountId: 'a1',
    window: { limit: 10 },
  });

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.records).toHaveLength(2);
  for (const record of result.data.records) {
    expect(record.derived).not.toContain(RAW_CUSTOMER_NAME);
    expect(record.derived).not.toContain(RAW_CUSTOMER_EMAIL);
    expect(record.derived).not.toContain(RAW_INVOICE_LINE);
    expect(record.breadcrumb.externalId).toMatch(/^(invoice|subscription):/);
  }
});

it('emits durable governed-raw on rawChunks (and ONLY there)', async () => {
  const connector = new StripeConnector({ client: fixtureClient(), synthesize });
  const result = await connector.read({
    kind: 'payment',
    workspaceId: 'w1',
    providerAccountId: 'a1',
    window: { limit: 10 },
  });

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const invoiceRecord = result.data.records[0]!;

  // GOVERNED-RAW: the invoice free text IS carried durably, but ONLY on rawChunks.
  const { rawChunks, ...nonRaw } = invoiceRecord;

  // rawChunks is defined and non-empty (the invoice fixture has free text).
  expect(rawChunks).toBeDefined();
  expect(rawChunks!.length).toBeGreaterThanOrEqual(1);

  // The raw is recoverable: a planted invoice description / line text round-trips.
  const reconstructed = rawChunks!.map((c) => c.text).join('');
  expect(reconstructed).toContain(RAW_INVOICE_LINE);
  expect(reconstructed).toContain(RAW_DESCRIPTION);
  expect(reconstructed).toContain(RAW_CUSTOMER_NAME);

  // seq is contiguous from 0.
  rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

  // Amounts and Stripe ids are NOT raw text: they must not be in rawText either.
  // The exact minor-unit amount (125000) flows into the reduced signals, never the
  // raw substrate; the customer/subscription ids flow into participantsHash only.
  expect(reconstructed).not.toContain('125000');
  expect(reconstructed).not.toContain(CUSTOMER_ID);
  expect(reconstructed).not.toContain(SUBSCRIPTION_ID);

  // Negative: the raw description / name / email / id appears NOWHERE outside rawChunks.
  const nonRawJson = JSON.stringify(nonRaw);
  expect(nonRawJson).not.toContain(RAW_INVOICE_LINE);
  expect(nonRawJson).not.toContain(RAW_DESCRIPTION);
  expect(nonRawJson).not.toContain(RAW_CUSTOMER_NAME);
  expect(nonRawJson).not.toContain(RAW_CUSTOMER_EMAIL);
  expect(nonRawJson).not.toContain(CUSTOMER_ID);
  expect(nonRawJson).not.toContain(SUBSCRIPTION_ID);
  // The exact minor-unit amount is excluded from every persisted field of this
  // record: the custom synthesize emits an amount CLASS, not the literal amount.
  expect(nonRawJson).not.toContain('125000');
});

it('DEFAULT synthesize (the shipped live path) buckets the exact amount out of derived', async () => {
  // The live factory (stripe/server.ts) and resolveLiveConnector wire Stripe with NO
  // injected synthesize, so production runs defaultSynthesize. This proves the SHIPPED
  // default path satisfies the governed-raw guarantee: the exact minor-unit amount
  // (125000) never reaches the durable `derived` line; it is bucketed to an amount CLASS.
  const connector = new StripeConnector({ client: fixtureClient() }); // no synthesize -> default
  const result = await connector.read({
    kind: 'payment',
    workspaceId: 'w1',
    providerAccountId: 'a1',
    window: { limit: 10 },
  });

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.records).toHaveLength(2);

  for (const record of result.data.records) {
    // The exact amount is bucketed, not emitted verbatim, anywhere on the record.
    const nonRaw = { ...record, rawChunks: undefined };
    expect(JSON.stringify(nonRaw)).not.toContain('125000');
    expect(record.derived).not.toContain('125000');

    // ...and the default line is still a coherent synthesized Stripe summary that
    // carries the amount CLASS plus the payment signals (not a body-free placeholder).
    expect(record.derived).toMatch(/^Stripe (invoice|subscription) is /);
    expect(record.derived).toMatch(/\b(large|standard)\b/);
    expect(record.derived).toContain('failure signal');
    expect(record.derived).toContain('churn signal');

    // Raw free text still never crosses into derived on the default path either.
    expect(record.derived).not.toContain(RAW_CUSTOMER_NAME);
    expect(record.derived).not.toContain(RAW_CUSTOMER_EMAIL);
    expect(record.derived).not.toContain(RAW_INVOICE_LINE);
  }

  // The 125000 invoice (> 100000) buckets to 'large'; assert the class boundary holds.
  expect(result.data.records[0]!.derived).toContain('large');
});

it('maps revoked Stripe OAuth tokens to ACTION_REQUIRED', async () => {
  const connector = new StripeConnector({
    client: {
      async listPaymentObjects() {
        return ok({ items: [] });
      },
      async probe() {
        return err({
          code: 'STRIPE_UNAUTHORIZED',
          message: 'Stripe token is invalid.',
          statusHint: 401,
        });
      },
    },
  });

  const result = await connector.healthCheck();

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.state).toBe('ACTION_REQUIRED');
});

it('keeps Stripe rate limits as transient ERROR health verdicts', async () => {
  const connector = new StripeConnector({
    client: {
      async listPaymentObjects() {
        return ok({ items: [] });
      },
      async probe() {
        return err({
          code: 'STRIPE_RATE_LIMITED',
          message: 'Stripe rate limit.',
          statusHint: 429,
        });
      },
    },
  });

  const result = await connector.healthCheck();

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.state).toBe('ERROR');
});
