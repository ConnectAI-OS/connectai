// Gmail demo seed: AsterOps email threads parsed by the REAL Gmail transport/connector via a synthetic
// fetch. The connected mailbox is the CEO (joi@asterops.example), looped in on the marquee threads, so
// every thread mentions the account address (the search parser drops threads that do not). Carries the
// load-bearing Acme-renewal chain (renewal gated on the SSO fix). No em dashes (CLAUDE.md).
import { ok, type AppResult } from "@connectai/result";
import { GmailConnector } from "@connectai/connections";
import { buildGmailTransports } from "../../../../packages/connections/src/connectors/server-connectors.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { ACCOUNT_EMAIL, PEOPLE, ACCOUNTS, daysAgoEpochMs } from "../fixtures/asterops.js";

const GMAIL_BASE = "/gmail/v1";
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");

interface ThreadSpec {
  id: string;
  daysAgo: number;
  from: { name: string; email: string };
  to: { name: string; email: string }[];
  cc?: { name: string; email: string }[];
  subject: string;
  body: string;
  outbound?: boolean;
}

const ACME = ACCOUNTS.acme;
const THREADS: ThreadSpec[] = [
  {
    id: "t_acme_renewal",
    daysAgo: 4,
    from: ACME.contact,
    to: [PEOPLE.headSales],
    cc: [PEOPLE.ceo],
    subject: "Acme annual renewal paperwork",
    body:
      "Hi Priya, sending over the renewal paperwork for the Acme annual contract for your review. " +
      "One blocker from our side: we cannot sign until the enterprise SSO issue is resolved, our security team " +
      "flagged it as a hard requirement for the renewal. Once SSO is fixed we are ready to move on the $48k renewal. Thanks, Tom.",
  },
  {
    id: "t_nimbus_security",
    daysAgo: 9,
    from: ACCOUNTS.nimbus.contact,
    to: [PEOPLE.ae],
    cc: [PEOPLE.ceo],
    subject: "Security questionnaire before we sign",
    body:
      "Hi Devon, before Nimbus Logistics can finalize, our security team needs the AsterOps security questionnaire " +
      "completed, SOC2 report, data retention policy, and SSO support details. Can you send those this week? Dana.",
  },
  {
    id: "t_orion_downtime",
    daysAgo: 6,
    from: PEOPLE.supportLead,
    outbound: true,
    to: [ACCOUNTS.orion.contact],
    cc: [PEOPLE.ceo],
    subject: "Apology for the recent downtime",
    body:
      "Hi Grace, apologies again for the downtime your team hit this week on Orion Health. We know this is the second " +
      "incident this month and we take the reliability concern seriously. I have escalated internally and will share a " +
      "remediation plan. We do not want this to put the renewal at risk. Sofia.",
  },
  {
    id: "t_mobile_launch",
    daysAgo: 3,
    from: PEOPLE.pm,
    to: [PEOPLE.ceo, PEOPLE.cto, PEOPLE.eng],
    subject: "Mobile app launch readiness",
    body:
      "Team, mobile app launch readiness check for the Q4 ship. Remaining blockers: the enterprise SSO bug (Ravi is on it, " +
      "also blocking the Acme renewal) and final QA. Targeting a November beta. Alex.",
  },
  {
    id: "t_stripe_invoice",
    daysAgo: 8,
    from: { name: "AsterOps Billing", email: "billing@asterops.example" },
    to: [PEOPLE.finance, PEOPLE.ceo],
    subject: "Invoice paid: Acme Robotics",
    body: "This is a receipt for the monthly invoice from Acme Robotics ($4,000) paid via Stripe. Lena, filed for the books.",
  },
];

function fmtAddr(p: { name: string; email: string }): string {
  return `${p.name} <${p.email}>`;
}

function threadResponse(spec: ThreadSpec): unknown {
  const headers = [
    { name: "From", value: fmtAddr(spec.from) },
    { name: "To", value: spec.to.map(fmtAddr).join(", ") },
    ...(spec.cc ? [{ name: "Cc", value: spec.cc.map(fmtAddr).join(", ") }] : []),
    { name: "Subject", value: spec.subject },
    { name: "Date", value: new Date(Number(daysAgoEpochMs(spec.daysAgo))).toUTCString() },
  ];
  return {
    id: spec.id,
    messages: [
      {
        id: `${spec.id}_m0`,
        threadId: spec.id,
        internalDate: daysAgoEpochMs(spec.daysAgo),
        labelIds: spec.outbound ? ["SENT"] : ["INBOX"],
        payload: { headers, body: { data: b64(spec.body) } },
      },
    ],
  };
}

function routes(): SyntheticRoute[] {
  return [
    { match: pathIs("GET", `${GMAIL_BASE}/users/me/threads`), respond: () => ({ threads: THREADS.map((t) => ({ id: t.id })) }) },
    {
      match: pathMatches("GET", new RegExp(`^${GMAIL_BASE}/users/me/threads/([^/]+)$`)),
      respond: (req) => {
        const id = req.url.pathname.split("/").pop();
        const spec = THREADS.find((t) => t.id === id);
        return spec ? threadResponse(spec) : { id, messages: [] };
      },
    },
    { match: pathIs("GET", `${GMAIL_BASE}/users/me/profile`), respond: () => ({ emailAddress: ACCOUNT_EMAIL, historyId: "1" }) },
    { match: pathIs("GET", `${GMAIL_BASE}/users/me/history`), respond: () => ({ history: [], historyId: "1" }) },
  ];
}

function mockGmailRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
  };
}

export const gmailSeed: DemoConnectorSeed = {
  connectorKey: "gmail",
  provider: "GMAIL",
  async read({ workspaceId, providerAccountId }) {
    const connector = new GmailConnector({
      repository: mockGmailRepository(),
      ...buildGmailTransports(buildSyntheticFetch(routes())),
    });
    const result = await connector.read({ kind: "email.thread", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`gmail read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
