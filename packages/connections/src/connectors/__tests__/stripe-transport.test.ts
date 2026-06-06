import { describe, expect, it } from 'vitest';
import { createStripeTransport } from '../stripe/transport.js';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

describe('Stripe transport', () => {
  it('lists invoices as derived-safe payment signals and honors the read window', async () => {
    const urls: string[] = [];
    const fetcher = async (url: string | URL | Request) => {
      const href = String(url);
      urls.push(href);
      if (href.includes('/v1/invoices')) {
        return jsonResponse({
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'in_test_123',
              object: 'invoice',
              created: 1780315200,
              total: 125000,
              amount_paid: 125000,
              currency: 'usd',
              status: 'paid',
              billing_reason: 'subscription_cycle',
              collection_method: 'charge_automatically',
              paid: true,
              attempted: true,
              attempt_count: 1,
              subscription: 'sub_test_123',
              customer: 'cus_test_123',
              customer_email: 'maria.lopez@example.com',
              customer_name: 'Maria Lopez',
              lines: {
                data: [{ description: 'Enterprise onboarding' }],
              },
              metadata: { owner: 'Dana Park' },
              livemode: false,
              hosted_invoice_url: 'https://pay.stripe.test/invoice',
            },
          ],
        });
      }
      if (href.includes('/v1/subscriptions/sub_test_123')) {
        return jsonResponse({
          id: 'sub_test_123',
          object: 'subscription',
          status: 'active',
          current_period_end: 1782916800,
        });
      }
      throw new Error(`unexpected URL ${href}`);
    };

    const client = createStripeTransport({
      accessToken: 'stripe-access-unit',
      fetcher,
      options: { apiBase: 'https://api.stripe.test', includeSecondaryObjects: false },
    });
    const result = await client.listPaymentObjects({
      window: {
        after: new Date('2026-06-01T00:00:00.000Z'),
        before: new Date('2026-06-03T00:00:00.000Z'),
        limit: 5,
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.items).toHaveLength(1);
    const item = result.data.items[0]!;
    expect(item.externalId).toBe('invoice:in_test_123');
    expect(item.rawText).toContain('maria.lopez@example.com');
    expect(item.rawText).toContain('Enterprise onboarding');
    // Governed-raw: amounts and Stripe ids are NOT raw substrate. collectRawText
    // pulls only human-readable free text, so the exact minor-unit amount and the
    // customer/subscription/invoice ids must not appear in rawText.
    expect(item.rawText).not.toContain('125000');
    expect(item.rawText).not.toContain('cus_test_123');
    expect(item.rawText).not.toContain('sub_test_123');
    expect(item.rawText).not.toContain('in_test_123');
    // Navigational URLs (which embed account ids / object secrets) are not raw substrate.
    expect(item.rawText).not.toContain('hosted_invoice_url');
    expect(item.rawText).not.toContain('https://pay.stripe.test/invoice');
    expect(item.signals).toMatchObject({
      objectType: 'invoice',
      amountMinor: 125000,
      currency: 'usd',
      status: 'paid',
      billingReason: 'subscription_cycle',
      subscriptionStatus: 'active',
      failureSignal: 'none',
      churnSignal: 'none',
    });
    expect(item.participantHandles).toEqual(['cus_test_123', 'sub_test_123']);
    expect(result.data.nextCursor).toBe('2026-06-01T12:00:00.000Z');

    const invoiceUrl = new URL(urls.find((u) => u.includes('/v1/invoices'))!);
    expect(invoiceUrl.searchParams.get('created[gte]')).toBe('1780272000');
    expect(invoiceUrl.searchParams.get('created[lte]')).toBe('1780444800');
    expect(invoiceUrl.searchParams.get('limit')).toBe('5');
  });

  it('classifies unauthorized probes as reauthorization failures', async () => {
    const client = createStripeTransport({
      accessToken: 'stripe-access-unit',
      fetcher: async () =>
        jsonResponse(
          { error: { type: 'invalid_request_error', code: 'api_key_expired' } },
          { status: 401 },
        ),
      options: { apiBase: 'https://api.stripe.test' },
    });

    const result = await client.probe();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('STRIPE_UNAUTHORIZED');
  });
});
