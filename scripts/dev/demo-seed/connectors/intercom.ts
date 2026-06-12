// Intercom demo seed: AsterOps support conversations parsed by the REAL intercom transport/connector
// via a synthetic fetch. Carries the Orion downtime escalations (churn signal), the Acme SSO ticket,
// and a happy Vela CSAT. Search returns ids + timestamps; each conversation is fetched in full.
// No em dashes (CLAUDE.md).
import { IntercomConnector } from "@connectai/connections";
import { createIntercomTransport } from "../../../../packages/connections/src/connectors/intercom/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, daysAgoUnixSec } from "../fixtures/asterops.js";

interface ConvoSpec {
  id: string;
  daysAgo: number;
  state: string;
  subject: string;
  body: string;
  contactId: string;
  reply: string;
}

const CONVOS: ConvoSpec[] = [
  {
    id: "ic_orion_down_1",
    daysAgo: 4,
    state: "closed",
    subject: "Orion Health: service downtime again",
    body: "Orion Health reporting another downtime incident this morning, the second this month. The customer is frustrated and the account is now a churn risk.",
    contactId: "contact_orion",
    reply: "Apologized and escalated to engineering; committed to a remediation plan and weekly reliability updates.",
  },
  {
    id: "ic_orion_down_2",
    daysAgo: 6,
    state: "closed",
    subject: "Orion Health: latency and errors",
    body: "Orion users hitting latency spikes and errors. Reliability is the top concern raised on the renewal.",
    contactId: "contact_orion",
    reply: "Acknowledged; tracked under the reliability work after the downtime incidents.",
  },
  {
    id: "ic_acme_sso",
    daysAgo: 3,
    state: "open",
    subject: "Acme: enterprise SSO timeline",
    body: "Acme Robotics asking when enterprise SSO will ship; it is a hard requirement for their renewal.",
    contactId: "contact_acme",
    reply: "Shared that the SSO fix is in progress and targeted to land within a week.",
  },
  {
    id: "ic_vela_csat",
    daysAgo: 8,
    state: "closed",
    subject: "Vela Foods: thanks for the upgrade",
    body: "Vela Foods thanking the team for a smooth plan upgrade. Positive CSAT.",
    contactId: "contact_vela",
    reply: "Glad to help, enjoy the new plan.",
  },
];

function searchResults(): unknown {
  return {
    conversations: CONVOS.map((c) => ({ id: c.id, state: c.state, updated_at: daysAgoUnixSec(c.daysAgo), created_at: daysAgoUnixSec(c.daysAgo + 1) })),
    pages: {},
  };
}

function conversationDetail(spec: ConvoSpec): unknown {
  return {
    id: spec.id,
    state: spec.state,
    priority: "priority",
    updated_at: daysAgoUnixSec(spec.daysAgo),
    created_at: daysAgoUnixSec(spec.daysAgo + 1),
    source: { id: `src_${spec.id}`, subject: spec.subject, body: spec.body, author: { id: spec.contactId } },
    contacts: { contacts: [{ id: spec.contactId }] },
    teammates: { admins: [{ id: PEOPLE.supportLead.email }], teammates: [{ id: PEOPLE.supportLead.email }] },
    conversation_parts: {
      conversation_parts: [{ id: `part_${spec.id}`, body: spec.reply, author: { id: PEOPLE.supportLead.email } }],
    },
  };
}

function routes(): SyntheticRoute[] {
  return [
    { match: pathIs("GET", "/me"), respond: () => ({ app: { id_code: "asterops" } }) },
    { match: pathIs("POST", "/conversations/search"), respond: () => searchResults() },
    {
      match: pathMatches("GET", /^\/conversations\/[^/]+$/),
      respond: (req) => {
        const id = req.url.pathname.split("/").pop();
        const spec = CONVOS.find((c) => c.id === id);
        return spec ? conversationDetail(spec) : { id, state: "closed", source: {}, conversation_parts: { conversation_parts: [] } };
      },
    },
  ];
}

export const intercomSeed: DemoConnectorSeed = {
  connectorKey: "intercom",
  async read({ workspaceId, providerAccountId }) {
    const connector = new IntercomConnector({
      client: createIntercomTransport({ token: "ic_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "support.ticket", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`intercom read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
