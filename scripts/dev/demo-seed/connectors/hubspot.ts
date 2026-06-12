// HubSpot demo seed: AsterOps deals parsed by the REAL hubspot transport/connector via a synthetic
// fetch. Carries the 4 pipeline deals: Acme renewal ($48k, contract-sent, gated on SSO), Nimbus
// ($30k, security-review), Orion ($22k, at-risk/churn), Vela (closed-won expansion). No em dashes.
import { HubSpotConnector } from "@connectai/connections";
import { createHubSpotTransport } from "../../../../packages/connections/src/connectors/hubspot/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, daysAgoIso, daysAgoEpochMs } from "../fixtures/asterops.js";

interface DealSpec {
  id: string;
  daysAgo: number;
  dealname: string;
  amount: string;
  dealstage: string;
  closeInDays: number; // negative = future
  owner: { name: string; email: string };
  companyId: string;
  description: string;
}

const DEALS: DealSpec[] = [
  {
    id: "deal_acme_renewal",
    daysAgo: 4,
    dealname: "Acme Robotics annual renewal",
    amount: "48000",
    dealstage: "contractsent",
    closeInDays: -20,
    owner: PEOPLE.headSales,
    companyId: "company_acme",
    description: "Annual renewal, contract sent. Gated on the enterprise SSO fix before Acme will sign. Closing this quarter.",
  },
  {
    id: "deal_nimbus_new",
    daysAgo: 9,
    dealname: "Nimbus Logistics new business",
    amount: "30000",
    dealstage: "securityreview",
    closeInDays: -35,
    owner: PEOPLE.ae,
    companyId: "company_nimbus",
    description: "New business, late stage. Pending the security questionnaire (SOC2, SSO) before Nimbus will sign.",
  },
  {
    id: "deal_orion_renewal",
    daysAgo: 2,
    dealname: "Orion Health renewal",
    amount: "22000",
    dealstage: "atrisk",
    closeInDays: -15,
    owner: PEOPLE.headSales,
    companyId: "company_orion",
    description: "Renewal at risk. Repeated downtime incidents have made Orion a churn risk; a save call is scheduled.",
  },
  {
    id: "deal_vela_expansion",
    daysAgo: 6,
    dealname: "Vela Foods expansion",
    amount: "12000",
    dealstage: "closedwon",
    closeInDays: 3,
    owner: PEOPLE.ae,
    companyId: "company_vela",
    description: "Expansion, closed won. Vela upgraded after a healthy quarter.",
  },
];

function dealObject(spec: DealSpec): unknown {
  return {
    id: spec.id,
    properties: {
      hs_object_id: spec.id,
      hs_lastmodifieddate: daysAgoEpochMs(spec.daysAgo),
      dealstage: spec.dealstage,
      pipeline: "default",
      amount: spec.amount,
      closedate: daysAgoIso(spec.closeInDays),
      hubspot_owner_id: spec.owner.email,
      dealname: spec.dealname,
      description: spec.description,
    },
    associations: {
      companies: { results: [{ id: spec.companyId, type: "deal_to_company" }] },
      contacts: { results: [{ id: `contact_${spec.companyId}`, type: "deal_to_contact" }] },
    },
    url: `https://app.hubspot.com/contacts/0/deal/${spec.id}`,
    updatedAt: daysAgoIso(spec.daysAgo),
  };
}

function routes(): SyntheticRoute[] {
  return [
    {
      match: pathMatches("POST", /^\/crm\/objects\/[^/]+\/deals\/search$/),
      respond: () => ({ results: DEALS.map(dealObject) }),
    },
    {
      match: pathMatches("GET", /^\/crm\/objects\/[^/]+\/deals\/[^/]+$/),
      respond: (req) => {
        const id = req.url.pathname.split("/").pop();
        const spec = DEALS.find((d) => d.id === id);
        return spec ? dealObject(spec) : { id, properties: {} };
      },
    },
  ];
}

export const hubspotSeed: DemoConnectorSeed = {
  connectorKey: "hubspot",
  async read({ workspaceId, providerAccountId }) {
    const connector = new HubSpotConnector({
      client: createHubSpotTransport({ accessToken: "hub_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "crm.record", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`hubspot read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
