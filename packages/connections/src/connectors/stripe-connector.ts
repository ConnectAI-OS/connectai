// StripeConnector: the connector-platform Stripe source. Read-only in MVP, API
// mechanism over Stripe REST, authenticated by Stripe Apps OAuth access tokens
// for production SaaS onboarding. Same DI shape as Slack and Notion: the live
// transport is injected as `client`.
//
// PRIVACY (database rules section 2 plus Stripe SPEC section 6): read() fetches
// payment-related objects, reduces them to payment status signals, then discards
// the raw. The returned LakeRecord carries ONLY synthesized payment facts plus a
// { provider: 'STRIPE', externalId } breadcrumb plus a single opaque
// participantsHash over Stripe object ids. Customer names, emails, billing or
// shipping addresses, payment method details, invoice line text, descriptions,
// receipt URLs, tax ids, cancellation comments, and metadata never appear on a
// LakeRecord.

import { err, ok, type AppResult } from '@connectai/result';
import type {
  ActionOutcome,
  CapabilityDescriptor,
  ConnectionStatus,
  Connector,
  ConnectorAction,
  LakeRecord,
  ReadQuery,
  ReadResult,
  ReadWindow,
} from '@connectai/connectors-core';
import { hashParticipants } from './privacy.js';

const STRIPE_CONNECTOR_ID = 'stripe';
const STRIPE_PROVIDER = 'STRIPE';

export const STRIPE_REQUIRED_PERMISSIONS = [
  'invoice_read',
  'subscription_read',
  'payment_intent_read',
  'charge_read',
  'customer_read',
  'balance_read',
  'payout_read',
] as const;

export type StripePaymentObjectType =
  | 'invoice'
  | 'subscription'
  | 'payment_intent'
  | 'charge'
  | 'payout';

export type StripeFailureSignal =
  | 'none'
  | 'failed_payment'
  | 'requires_action'
  | 'refunded'
  | 'disputed'
  | 'unknown';

export type StripeChurnSignal = 'none' | 'at_risk' | 'canceled' | 'paused' | 'unknown';

export interface StripePaymentSignals {
  objectType: StripePaymentObjectType;
  amountMinor: number;
  currency: string;
  status: string;
  billingReason: string;
  collectionMethod: string;
  paid: boolean;
  attempted: boolean;
  attemptCount: number;
  subscriptionStatus: string;
  paymentIntentStatus: string;
  chargeStatus: string;
  payoutStatus: string;
  livemode: boolean;
  recurring: boolean;
  failureSignal: StripeFailureSignal;
  churnSignal: StripeChurnSignal;
}

export interface StripePaymentObject {
  // The provider episode-unit id, prefixed with the object family to avoid
  // collisions across Stripe object namespaces.
  externalId: string;
  occurredAt: Date | null;
  // Transient raw provider material retained only for the synthesizer boundary
  // and privacy fixtures. Stripe V1 synthesis receives reduced signals only,
  // never this text.
  rawText: string;
  // Stripe ids only, usually customer and subscription ids. These feed
  // hashParticipants() and are discarded before returning.
  participantHandles: string[];
  permalink: string;
  signals: StripePaymentSignals;
}

export interface StripeClient {
  listPaymentObjects(args: {
    window?: ReadWindow;
  }): Promise<AppResult<{ items: StripePaymentObject[]; nextCursor?: string }>>;
  probe(): Promise<AppResult<string>>;
}

export type StripeSynthesize = (input: {
  signals: StripePaymentSignals;
}) => string | Promise<string>;

const defaultSynthesize: StripeSynthesize = ({ signals }) => {
  const amount = `${signals.amountMinor} ${signals.currency.toUpperCase()}`;
  return `Stripe ${signals.objectType} is ${signals.status} for ${amount}; billing reason ${signals.billingReason}, subscription status ${signals.subscriptionStatus}, payment status ${signals.paymentIntentStatus}, failure signal ${signals.failureSignal}, churn signal ${signals.churnSignal}.`;
};

export type StripeConnectorDeps = {
  client?: StripeClient;
  synthesize?: StripeSynthesize;
  scopes?: readonly string[];
};

function notIntegrated(operation: string): AppResult<never> {
  return err({
    code: 'STRIPE_CONNECTOR_NOT_INTEGRATED',
    message: `${operation} is not configured for this connector context`,
    statusHint: 501,
  });
}

export class StripeConnector implements Connector {
  constructor(private readonly deps: StripeConnectorDeps = {}) {}

  capabilities(): CapabilityDescriptor {
    return {
      connectorId: STRIPE_CONNECTOR_ID,
      provider: STRIPE_PROVIDER,
      reads: ['payment'],
      actions: [],
      scopes: this.deps.scopes ? [...this.deps.scopes] : [...STRIPE_REQUIRED_PERMISSIONS],
    };
  }

  async read(query: ReadQuery): Promise<AppResult<ReadResult>> {
    if (query.kind !== 'payment') {
      return err({
        code: 'STRIPE_READ_KIND_UNSUPPORTED',
        message: `StripeConnector cannot read kind '${query.kind}'`,
        statusHint: 400,
      });
    }
    if (!this.deps.client) return notIntegrated('Stripe read');

    const listed = await this.deps.client.listPaymentObjects({ window: query.window });
    if (!listed.ok) return listed;

    const synthesize = this.deps.synthesize ?? defaultSynthesize;
    const records: LakeRecord[] = [];

    for (const item of listed.data.items) {
      // REDUCE-AND-DISCARD: rawText remains out of the synthesizer. Only reduced
      // payment signals can shape durable text.
      const derived = await synthesize({ signals: item.signals });
      const participantsHash = hashParticipants(item.participantHandles);

      records.push({
        connectorId: STRIPE_CONNECTOR_ID,
        kind: 'payment',
        derived,
        breadcrumb: {
          provider: STRIPE_PROVIDER,
          externalId: item.externalId,
          ...(item.permalink ? { permalink: item.permalink } : {}),
        },
        occurredAt: item.occurredAt,
        ...(participantsHash ? { participantsHash } : {}),
      });
    }

    return ok({ records, nextCursor: listed.data.nextCursor });
  }

  async act(action: ConnectorAction): Promise<AppResult<ActionOutcome>> {
    return err({
      code: 'STRIPE_ACT_UNSUPPORTED',
      message: `StripeConnector is read-only and cannot act on kind '${action.kind}'`,
      statusHint: 400,
    });
  }

  async healthCheck(): Promise<AppResult<ConnectionStatus>> {
    if (!this.deps.client) return notIntegrated('Stripe health check');
    const probe = await this.deps.client.probe();
    if (probe.ok) return ok({ state: 'HEALTHY' });
    const code = probe.error.code;
    const isReauth =
      code === 'STRIPE_UNAUTHORIZED' ||
      code === 'STRIPE_FORBIDDEN' ||
      code === 'STRIPE_RESTRICTED_KEY_MISSING_PERMISSION';
    if (isReauth) {
      return ok({
        state: 'ACTION_REQUIRED',
        reason: `Stripe auth check failed (${code}); reconnect the Stripe account.`,
      });
    }
    return ok({
      state: 'ERROR',
      reason: `Stripe health check error (${code}).`,
    });
  }
}
