// Granola demo seed: AsterOps meeting transcripts parsed by the REAL granola transport/connector via a
// synthetic fetch. Carries the load-bearing decisions: the Acme QBR (renewal contingent on the SSO
// fix, owner Ravi) and the mobile-launch readiness (ship-date decision, blocker = SSO). No em dashes.
import { GranolaConnector } from "@connectai/connections";
import { createGranolaTransport } from "../../../../packages/connections/src/connectors/granola/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, daysAgoIso } from "../fixtures/asterops.js";

interface NoteSpec {
  id: string;
  daysAgo: number;
  summary: string;
  transcript: { speaker: string; text: string }[];
}

const NOTES: NoteSpec[] = [
  {
    id: "gn_acme_qbr",
    daysAgo: 5,
    summary: "Acme QBR: renewal is contingent on shipping enterprise SSO.",
    transcript: [
      { speaker: PEOPLE.headSales.name, text: "Tom from Acme was clear: they will not sign the renewal until enterprise SSO ships." },
      { speaker: PEOPLE.eng.name, text: "I own the SSO fix. It is the same bug blocking the mobile launch. I can have it ready in about a week." },
      { speaker: PEOPLE.headSales.name, text: "Decision: we commit to the SSO fix as the gate for the $48k Acme renewal, Ravi owns it." },
    ],
  },
  {
    id: "gn_mobile_readiness",
    daysAgo: 2,
    summary: "Mobile launch readiness: ship-date decision, SSO is the remaining blocker.",
    transcript: [
      { speaker: PEOPLE.pm.name, text: "Where are we on the mobile launch? What is left before we can ship?" },
      { speaker: PEOPLE.eng.name, text: "The enterprise SSO bug is the main blocker. Once that lands, QA is the only thing left." },
      { speaker: PEOPLE.cto.name, text: "Decision: we target a November beta and gate the launch on the SSO fix landing first." },
    ],
  },
  {
    id: "gn_orion_save",
    daysAgo: 1,
    summary: "Orion Health save call: churn risk after repeated downtime.",
    transcript: [
      { speaker: PEOPLE.supportLead.name, text: "Grace at Orion is frustrated, this is the second downtime incident this month and they are considering leaving." },
      { speaker: PEOPLE.cto.name, text: "We commit to a remediation plan and weekly reliability updates to save the Orion account." },
    ],
  },
];

function noteDetail(spec: NoteSpec): unknown {
  return {
    id: spec.id,
    created_at: daysAgoIso(spec.daysAgo),
    summary: spec.summary,
    transcript: spec.transcript.map((t) => ({ text: t.text, speaker: t.speaker })),
  };
}

function routes(): SyntheticRoute[] {
  return [
    {
      match: pathMatches("GET", /^\/v1\/notes\/[^/]+$/),
      respond: (req) => {
        const id = req.url.pathname.split("/").pop();
        const spec = NOTES.find((n) => n.id === id);
        return spec ? noteDetail(spec) : { id, created_at: daysAgoIso(0), summary: "", transcript: [] };
      },
    },
    {
      match: pathIs("GET", "/v1/notes"),
      respond: () => ({ notes: NOTES.map((n) => ({ id: n.id, created_at: daysAgoIso(n.daysAgo) })), hasMore: false }),
    },
  ];
}

export const granolaSeed: DemoConnectorSeed = {
  connectorKey: "granola",
  provider: "GRANOLA",
  async read({ workspaceId, providerAccountId }) {
    const connector = new GranolaConnector({
      client: createGranolaTransport({ apiKey: "grn_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "meeting.transcript", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`granola read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
