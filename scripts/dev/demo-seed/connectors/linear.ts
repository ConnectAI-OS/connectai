// Linear demo seed: AsterOps issues parsed by the REAL linear transport/connector via a synthetic
// fetch over the GraphQL endpoint. Carries the SSO-bug issue (assignee Ravi, blocks the Acme renewal +
// the mobile launch) plus the mobile-launch and website-redesign issues. No em dashes (CLAUDE.md).
import { LinearConnector } from "@connectai/connections";
import { createLinearTransport } from "../../../../packages/connections/src/connectors/linear/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, daysAgoIso } from "../fixtures/asterops.js";

interface IssueSpec {
  identifier: string;
  daysAgo: number;
  title: string;
  description: string;
  assignee: { name: string; email: string };
  stateType: string;
  labels: string[];
}

const ISSUES: IssueSpec[] = [
  {
    identifier: "ENG-101",
    daysAgo: 4,
    title: "Enterprise SSO bug (SAML login fails)",
    description:
      "SAML SSO login fails for enterprise customers. This is a hard blocker for the Acme Robotics renewal and is " +
      "also blocking the Q4 mobile app launch. Owner: Ravi. Target: land within a week.",
    assignee: PEOPLE.eng,
    stateType: "started",
    labels: ["blocker", "customer:Acme", "sso"],
  },
  {
    identifier: "ENG-110",
    daysAgo: 6,
    title: "Mobile app launch epic",
    description: "Tracking the Q4 mobile app launch. Gated on the enterprise SSO fix (ENG-101) and final QA.",
    assignee: PEOPLE.pm,
    stateType: "started",
    labels: ["mobile", "launch"],
  },
  {
    identifier: "ENG-120",
    daysAgo: 2,
    title: "Final QA pass for mobile launch",
    description: "Run the full QA suite for the mobile app before the November beta.",
    assignee: PEOPLE.eng,
    stateType: "unstarted",
    labels: ["mobile", "qa"],
  },
  {
    identifier: "WEB-20",
    daysAgo: 9,
    title: "Website redesign: new marketing site",
    description: "Implement the new AsterOps marketing site per the redesign brief. Target a 30% trial-conversion lift.",
    assignee: PEOPLE.cto,
    stateType: "started",
    labels: ["website"],
  },
  {
    identifier: "ENG-95",
    daysAgo: 14,
    title: "Reliability: add health checks for Orion-style downtime",
    description: "After the Orion Health downtime incidents, add proactive health checks and alerting to prevent churn.",
    assignee: PEOPLE.eng,
    stateType: "completed",
    labels: ["reliability"],
  },
];

function issueNode(spec: IssueSpec): unknown {
  return {
    id: `lin_${spec.identifier}`,
    identifier: spec.identifier,
    title: spec.title,
    description: spec.description,
    createdAt: daysAgoIso(spec.daysAgo),
    updatedAt: daysAgoIso(spec.daysAgo),
    url: `https://linear.app/asterops/issue/${spec.identifier}`,
    priority: 1,
    priorityLabel: "Urgent",
    estimate: null,
    creator: { id: PEOPLE.pm.email },
    assignee: { id: spec.assignee.email },
    team: { id: "team_eng" },
    state: { id: `state_${spec.stateType}`, type: spec.stateType },
    project: { id: "proj_mobile", status: { type: "started" } },
    cycle: null,
    labels: { nodes: spec.labels.map((name) => ({ name })) },
    comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  };
}

function routes(): SyntheticRoute[] {
  return [
    {
      match: pathIs("POST", "/graphql"),
      respond: (req) => {
        const query = String((req.body as { query?: unknown })?.query ?? "");
        if (query.includes("viewer")) return { data: { viewer: { id: "u_viewer" } } };
        return {
          data: { issues: { nodes: ISSUES.map(issueNode), pageInfo: { hasNextPage: false, endCursor: null } } },
        };
      },
    },
  ];
}

export const linearSeed: DemoConnectorSeed = {
  connectorKey: "linear",
  async read({ workspaceId, providerAccountId }) {
    const connector = new LinearConnector({
      client: createLinearTransport({ accessToken: "lin_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "issue.item", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`linear read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
