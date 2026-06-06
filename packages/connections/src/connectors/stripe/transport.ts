// Live StripeClient over Stripe REST (https://api.stripe.com). The access token
// is injected by the live factory (read from the vault); this transport never
// reads the vault and never logs tokens.
//
// Enumerate invoices first, then bounded secondary objects when enabled. The
// transport returns rawText only for the connector's reduce-and-discard boundary,
// and returns structured payment signals for durable synthesis.

import { err, ok, type AppResult } from '@connectai/result';
import type { ReadWindow } from '@connectai/connectors-core';
import type {
  StripeClient,
  StripeChurnSignal,
  StripeFailureSignal,
  StripePaymentObject,
  StripePaymentObjectType,
  StripePaymentSignals,
} from '../stripe-connector.js';

const STRIPE_API_BASE = 'https://api.stripe.com';
const DEFAULT_PAGE_LIMIT = 100;

type Fetcher = typeof fetch;

export interface StripeTransportOptions {
  apiBase?: string;
  pageLimit?: number;
  includeSecondaryObjects?: boolean;
}

interface StripeListPage {
  data?: unknown[];
  has_more?: boolean;
}

function authHeaders(accessToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/json',
  };
}

function classify(status: number, body: unknown): string {
  const code =
    body && typeof body === 'object'
      ? String(
          (body as Record<string, unknown>)['error'] &&
            typeof (body as Record<string, unknown>)['error'] === 'object'
            ? ((body as { error?: { code?: unknown; type?: unknown } }).error?.code ??
                (body as { error?: { type?: unknown } }).error?.type ??
                '')
            : '',
        )
      : '';
  if (status === 401) return 'STRIPE_UNAUTHORIZED';
  if (status === 403) return 'STRIPE_FORBIDDEN';
  if (status === 429) return 'STRIPE_RATE_LIMITED';
  if (/permission|restricted/i.test(code)) {
    return 'STRIPE_RESTRICTED_KEY_MISSING_PERMISSION';
  }
  return 'STRIPE_PROVIDER_ERROR';
}

function toUnixSeconds(date: Date): string {
  return String(Math.floor(date.getTime() / 1000));
}

function dateFromUnix(value: unknown): Date | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return new Date(value * 1000);
}

function stringField(obj: unknown, key: string): string {
  if (!obj || typeof obj !== 'object') return '';
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

function numberField(obj: unknown, key: string): number {
  if (!obj || typeof obj !== 'object') return 0;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function booleanField(obj: unknown, key: string): boolean {
  if (!obj || typeof obj !== 'object') return false;
  return (obj as Record<string, unknown>)[key] === true;
}

function objectId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const id = (value as Record<string, unknown>)['id'];
    return typeof id === 'string' ? id : '';
  }
  return '';
}

function collectRawText(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const o = obj as Record<string, unknown>;
  const values: string[] = [];
  // Human-readable free text ONLY (governed-raw substrate). Deliberately excludes
  // receipt_url / hosted_invoice_url / invoice_pdf: those are navigational URLs that
  // embed Stripe account ids and object secrets (not raw substrate, no recall value),
  // and the breadcrumb permalink already covers navigation. Pure numeric amounts and
  // object ids are likewise never collected (they are signals / participantsHash).
  for (const key of [
    'customer_email',
    'customer_name',
    'customer_phone',
    'description',
    'statement_descriptor',
    'cancellation_details',
    'metadata',
  ]) {
    const value = o[key];
    if (typeof value === 'string' && value) values.push(value);
    if (value && typeof value === 'object') values.push(JSON.stringify(value));
  }
  const lines = o['lines'];
  if (lines && typeof lines === 'object') {
    const data = (lines as Record<string, unknown>)['data'];
    if (Array.isArray(data)) {
      for (const line of data) {
        if (!line || typeof line !== 'object') continue;
        const description = (line as Record<string, unknown>)['description'];
        if (typeof description === 'string' && description) values.push(description);
      }
    }
  }
  return values.join('\n');
}

function dashboardPath(type: StripePaymentObjectType, id: string, livemode: boolean): string {
  const mode = livemode ? '' : 'test/';
  const collection =
    type === 'payment_intent' ? 'payments' : type === 'charge' ? 'payments' : `${type}s`;
  return `https://dashboard.stripe.com/${mode}${collection}/${encodeURIComponent(id)}`;
}

function failureSignal(signals: {
  objectType: StripePaymentObjectType;
  status: string;
  paid: boolean;
  chargeStatus: string;
  paymentIntentStatus: string;
}): StripeFailureSignal {
  if (signals.status === 'refunded') return 'refunded';
  if (signals.status === 'disputed') return 'disputed';
  if (signals.paid) return 'none';
  if (signals.status === 'paid' || signals.status === 'succeeded') return 'none';
  if (signals.paymentIntentStatus === 'requires_action') return 'requires_action';
  if (
    signals.status === 'failed' ||
    signals.status === 'past_due' ||
    signals.chargeStatus === 'failed' ||
    signals.paymentIntentStatus === 'requires_payment_method'
  ) {
    return 'failed_payment';
  }
  return 'unknown';
}

function churnSignal(subscriptionStatus: string): StripeChurnSignal {
  if (subscriptionStatus === 'canceled' || subscriptionStatus === 'unpaid') return 'canceled';
  if (subscriptionStatus === 'paused') return 'paused';
  if (subscriptionStatus === 'past_due' || subscriptionStatus === 'incomplete') return 'at_risk';
  if (subscriptionStatus === 'active' || subscriptionStatus === 'trialing') return 'none';
  return 'unknown';
}

function signalsFor(
  objectType: StripePaymentObjectType,
  obj: unknown,
  relatedSubscriptionStatus: string,
): StripePaymentSignals {
  const currency = stringField(obj, 'currency').toLowerCase() || 'unknown';
  const status = stringField(obj, 'status') || (booleanField(obj, 'paid') ? 'paid' : 'unknown');
  const subscriptionStatus =
    objectType === 'subscription' ? status : relatedSubscriptionStatus || 'unknown';
  const amountMinor =
    numberField(obj, 'total') ||
    numberField(obj, 'amount') ||
    numberField(obj, 'amount_paid') ||
    numberField(obj, 'amount_received');
  const paymentIntentStatus =
    objectType === 'payment_intent'
      ? status
      : stringField(obj, 'payment_intent_status') || 'unknown';
  const chargeStatus =
    objectType === 'charge' ? status : stringField(obj, 'charge_status') || 'unknown';
  const paid =
    booleanField(obj, 'paid') ||
    status === 'paid' ||
    status === 'succeeded' ||
    status === 'available';
  const base = {
    objectType,
    amountMinor,
    currency,
    status,
    billingReason: stringField(obj, 'billing_reason') || 'unknown',
    collectionMethod: stringField(obj, 'collection_method') || 'unknown',
    paid,
    attempted: booleanField(obj, 'attempted'),
    attemptCount: numberField(obj, 'attempt_count'),
    subscriptionStatus,
    paymentIntentStatus,
    chargeStatus,
    payoutStatus: objectType === 'payout' ? status : 'unknown',
    livemode: booleanField(obj, 'livemode'),
    recurring:
      Boolean(objectId((obj as Record<string, unknown>)['subscription'])) ||
      objectType === 'subscription',
  };
  return {
    ...base,
    failureSignal: failureSignal(base),
    churnSignal: churnSignal(subscriptionStatus),
  };
}

function participantHandles(obj: unknown): string[] {
  if (!obj || typeof obj !== 'object') return [];
  const o = obj as Record<string, unknown>;
  return [
    objectId(o['customer']),
    objectId(o['subscription']),
    objectId(o['payment_intent']),
    objectId(o['charge']),
  ].filter((value) => value.length > 0);
}

function paymentObject(
  type: StripePaymentObjectType,
  obj: unknown,
  relatedSubscriptionStatus = '',
): StripePaymentObject | null {
  const id = objectId(obj);
  if (!id) return null;
  const occurredAt =
    dateFromUnix((obj as Record<string, unknown>)['created']) ??
    dateFromUnix((obj as Record<string, unknown>)['current_period_end']) ??
    dateFromUnix((obj as Record<string, unknown>)['arrival_date']);
  const signals = signalsFor(type, obj, relatedSubscriptionStatus);
  return {
    externalId: `${type}:${id}`,
    occurredAt,
    rawText: collectRawText(obj),
    participantHandles: participantHandles(obj),
    permalink: dashboardPath(type, id, signals.livemode),
    signals,
  };
}

export function createStripeTransport(args: {
  accessToken: string;
  fetcher?: Fetcher;
  options?: StripeTransportOptions;
}): StripeClient {
  const apiBase = args.options?.apiBase ?? STRIPE_API_BASE;
  const fetcher = args.fetcher ?? fetch;
  const pageLimit =
    args.options?.pageLimit && args.options.pageLimit > 0
      ? args.options.pageLimit
      : DEFAULT_PAGE_LIMIT;
  const includeSecondaryObjects = args.options?.includeSecondaryObjects ?? true;

  async function getJson(
    path: string,
    params?: URLSearchParams,
  ): Promise<{
    ok: boolean;
    status: number;
    data: unknown;
  }> {
    const url = new URL(`${apiBase}${path}`);
    if (params) {
      for (const [key, value] of params) url.searchParams.append(key, value);
    }
    const response = await fetcher(url.toString(), {
      headers: authHeaders(args.accessToken),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }

  async function listStripeObjects(
    path: string,
    window: ReadWindow | undefined,
    cap: number | undefined,
  ): Promise<AppResult<{ objects: unknown[]; watermark?: Date }>> {
    const objects: unknown[] = [];
    let cursor: string | undefined;
    let watermark: Date | undefined = window?.sinceCursor
      ? new Date(window.sinceCursor)
      : window?.after;
    for (;;) {
      const params = new URLSearchParams();
      params.set('limit', String(Math.min(pageLimit, cap ?? pageLimit)));
      const lower = window?.sinceCursor ?? (window?.after ? window.after.toISOString() : undefined);
      if (lower) params.set('created[gte]', toUnixSeconds(new Date(lower)));
      if (window?.before) params.set('created[lte]', toUnixSeconds(window.before));
      if (cursor) params.set('starting_after', cursor);
      const page = await getJson(path, params);
      if (!page.ok) {
        return err({
          code: classify(page.status, page.data),
          message: `Stripe list ${path} failed (HTTP ${page.status})`,
          statusHint: page.status,
        });
      }
      const data = page.data as StripeListPage;
      const rows = Array.isArray(data?.data) ? data.data : [];
      for (const row of rows) {
        objects.push(row);
        const occurredAt = dateFromUnix((row as Record<string, unknown>)['created']);
        if (occurredAt && (!watermark || occurredAt.getTime() > watermark.getTime())) {
          watermark = occurredAt;
        }
        if (cap && objects.length >= cap) break;
      }
      if (cap && objects.length >= cap) break;
      const hasMore = data?.has_more === true;
      const lastId = rows.length > 0 ? objectId(rows[rows.length - 1]) : '';
      if (!hasMore || !lastId) break;
      cursor = lastId;
    }
    return ok({ objects, watermark });
  }

  async function retrieveSubscriptionStatus(subscriptionId: string): Promise<string> {
    if (!subscriptionId) return '';
    const res = await getJson(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
    if (!res.ok) return '';
    return stringField(res.data, 'status');
  }

  async function listOneFamily(
    type: StripePaymentObjectType,
    path: string,
    window: ReadWindow | undefined,
    cap: number | undefined,
  ): Promise<AppResult<{ items: StripePaymentObject[]; watermark?: Date }>> {
    const listed = await listStripeObjects(path, window, cap);
    if (!listed.ok) return listed;
    const items: StripePaymentObject[] = [];
    for (const obj of listed.data.objects) {
      const subStatus =
        type === 'invoice'
          ? await retrieveSubscriptionStatus(
              objectId((obj as Record<string, unknown>)['subscription']),
            )
          : '';
      const item = paymentObject(type, obj, subStatus);
      if (item) items.push(item);
    }
    return ok({ items, watermark: listed.data.watermark });
  }

  return {
    async probe(): Promise<AppResult<string>> {
      const res = await getJson('/v1/balance');
      if (!res.ok) {
        return err({
          code: classify(res.status, res.data),
          message: `Stripe balance probe failed (HTTP ${res.status})`,
          statusHint: res.status,
        });
      }
      return ok('stripe-account');
    },

    async listPaymentObjects({
      window,
    }: {
      window?: ReadWindow;
    }): Promise<AppResult<{ items: StripePaymentObject[]; nextCursor?: string }>> {
      const cap = window?.limit && window.limit > 0 ? window.limit : undefined;
      const items: StripePaymentObject[] = [];
      let watermark: Date | undefined = window?.sinceCursor
        ? new Date(window.sinceCursor)
        : window?.after;

      const append = async (type: StripePaymentObjectType, path: string) => {
        const remaining = cap ? Math.max(cap - items.length, 0) : undefined;
        if (remaining === 0) return ok(undefined);
        const listed = await listOneFamily(type, path, window, remaining);
        if (!listed.ok) return listed;
        items.push(...listed.data.items);
        if (
          listed.data.watermark &&
          (!watermark || listed.data.watermark.getTime() > watermark.getTime())
        ) {
          watermark = listed.data.watermark;
        }
        return ok(undefined);
      };

      const invoices = await append('invoice', '/v1/invoices');
      if (!invoices.ok) return invoices;

      if (includeSecondaryObjects && (!cap || items.length < cap)) {
        for (const [type, path] of [
          ['subscription', '/v1/subscriptions'],
          ['payment_intent', '/v1/payment_intents'],
          ['charge', '/v1/charges'],
          ['payout', '/v1/payouts'],
        ] as const) {
          const result = await append(type, path);
          if (!result.ok) return result;
          if (cap && items.length >= cap) break;
        }
      }

      items.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
      const limited = cap ? items.slice(0, cap) : items;
      return ok({
        items: limited,
        ...(watermark && !Number.isNaN(watermark.getTime())
          ? { nextCursor: watermark.toISOString() }
          : {}),
      });
    },
  };
}
