// StripeConnector: the connector-platform Stripe source. Read-only in MVP, API
// mechanism over Stripe REST, authenticated by Stripe Apps OAuth access tokens
// for production SaaS onboarding. Same DI shape as Slack and Notion: the live
// transport is injected as `client`.
//
// PRIVACY (GOVERNED-RAW, database rules section 2 plus Stripe SPEC section 6):
// read() fetches payment-related objects and reduces them to payment status
// signals for the synthesized `derived` line. Under governed-raw the human-readable
// raw text of each object (the structured-record free text: invoice/charge
// description, line-item descriptions, statement descriptor, customer name/email,
// cancellation comment, free-text metadata) is durably retained, but ONLY on the
// dedicated `rawChunks` field, token-windowed via the shared windowRawText. Raw is
// allowed THERE and ONLY there: it stays off `derived`, the breadcrumb, and every
// other non-rawChunks field. Pure numeric amounts and Stripe object ids are NOT
// raw text: the EXACT minor-unit amount flows into the reduced signals only and is
// bucketed to a coarse amount CLASS (never emitted verbatim) by the synthesizer
// before it reaches the durable `derived` line; Stripe ids flow into the single
// opaque participantsHash. The breadcrumb carries only { provider: 'STRIPE',
// externalId, permalink }.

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
import { windowRawText } from './raw-window.js';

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
  // The human-readable raw text the connector holds for this object (invoice /
  // charge / line-item descriptions, statement descriptor, customer name/email,
  // cancellation comment, free-text metadata), assembled by the transport. Under
  // GOVERNED-RAW it is durably retained, but ONLY by being token-windowed onto the
  // LakeRecord `rawChunks` field below. It never reaches `derived` (the synthesizer
  // receives reduced signals only) and never any other non-rawChunks field. Pure
  // numeric amounts and Stripe ids are excluded from this string by the transport.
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

// GOVERNED-RAW (database rules section 2): the EXACT monetary amount is sensitive
// and is NEVER emitted verbatim into the durable `derived` line. The default
// synthesizer (the one the live factory ships when no model-backed synthesize is
// injected) buckets `amountMinor` into a coarse amount CLASS, mirroring the class
// boundary the contract tests assert (amountMinor > 100000 => large). The literal
// minor-unit amount stays in the reduced signals only and is excluded from
// rawChunks by the transport; it must not appear anywhere durable.
export function amountClass(amountMinor: number): 'large' | 'standard' {
  return amountMinor > 100000 ? 'large' : 'standard';
}

const defaultSynthesize: StripeSynthesize = ({ signals }) => {
  const amount = `${amountClass(signals.amountMinor)} (${signals.currency.toUpperCase()})`;
  return `Stripe ${signals.objectType} is ${signals.status} for a ${amount} amount; billing reason ${signals.billingReason}, subscription status ${signals.subscriptionStatus}, payment status ${signals.paymentIntentStatus}, failure signal ${signals.failureSignal}, churn signal ${signals.churnSignal}.`;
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
      // The synthesizer receives reduced payment signals only: rawText never shapes
      // the derived line (no descriptions / names / metadata in `derived`).
      const derived = await synthesize({ signals: item.signals });
      const participantsHash = hashParticipants(item.participantHandles);
      // GOVERNED-RAW (database rules section 2, allowed durable: chunked raw provider
      // content). The object's human-readable raw text is token-windowed onto the
      // dedicated rawChunks field via the shared windowRawText (which cleans + windows).
      // This is the ONLY field carrying raw; omitted when the object has no free text.
      const rawChunks = windowRawText(item.rawText);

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
        ...(rawChunks.length > 0 ? { rawChunks } : {}),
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
