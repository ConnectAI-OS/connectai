// Stripe demo seed: AsterOps invoices parsed by the REAL stripe transport/connector via a synthetic
// fetch. Carries the MRR composition (Acme $4k paid, Orion $1.8k OVERDUE = churn signal, Vela $2.4k
// recent upgrade). Non-invoice list endpoints return empty so the connector aggregates cleanly.
// No em dashes (CLAUDE.md).
import { StripeConnector } from "@connectai/connections";
import { createStripeTransport } from "../../../../packages/connections/src/connectors/stripe/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { daysAgoUnixSec } from "../fixtures/asterops.js";

interface InvoiceSpec {
  id: string;
  customerKey: string;
  customerName: string;
  daysAgo: number;
  status: string;
  amountCents: number;
  paid: boolean;
  description: string;
}

const INVOICES: InvoiceSpec[] = [
  {
    id: "in_acme",
    customerKey: "cus_acme",
    customerName: "Acme Robotics",
    daysAgo: 8,
    status: "paid",
    amountCents: 400000,
    paid: true,
    description: "Acme Robotics monthly subscription, $4,000. AsterOps Pro plan.",
  },
  {
    id: "in_orion",
    customerKey: "cus_orion",
    customerName: "Orion Health",
    daysAgo: 5,
    status: "open",
    amountCents: 180000,
    paid: false,
    description: "Orion Health monthly subscription, $1,800. PAYMENT OVERDUE, usage down, churn risk.",
  },
  {
    id: "in_vela",
    customerKey: "cus_vela",
    customerName: "Vela Foods",
    daysAgo: 3,
    status: "paid",
    amountCents: 240000,
    paid: true,
    description: "Vela Foods monthly subscription, $2,400. Recent upgrade (expansion).",
  },
];

function invoiceObject(spec: InvoiceSpec): unknown {
  return {
    id: spec.id,
    object: "invoice",
    created: daysAgoUnixSec(spec.daysAgo),
    currency: "usd",
    status: spec.status,
    total: spec.amountCents,
    amount_paid: spec.paid ? spec.amountCents : 0,
    paid: spec.paid,
    billing_reason: "subscription_cycle",
    collection_method: "charge_automatically",
    customer: spec.customerKey,
    subscription: `sub_${spec.customerKey}`,
    description: spec.description,
    customer_name: spec.customerName,
    livemode: false,
    lines: { data: [{ description: `${spec.customerName}: ${spec.description}` }] },
  };
}

function emptyList(): unknown {
  return { object: "list", data: [], has_more: false };
}

function routes(): SyntheticRoute[] {
  return [
    { match: pathIs("GET", "/v1/balance"), respond: () => ({ object: "balance", available: [] }) },
    { match: pathIs("GET", "/v1/invoices"), respond: () => ({ object: "list", data: INVOICES.map(invoiceObject), has_more: false }) },
    // Other payment object lists the connector may read: empty, so only the invoices land.
    { match: pathMatches("GET", /^\/v1\/(subscriptions|payment_intents|charges|payouts)$/), respond: () => emptyList() },
  ];
}

export const stripeSeed: DemoConnectorSeed = {
  connectorKey: "stripe",
  async read({ workspaceId, providerAccountId }) {
    const connector = new StripeConnector({
      client: createStripeTransport({ accessToken: "sk_test_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "payment", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`stripe read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
