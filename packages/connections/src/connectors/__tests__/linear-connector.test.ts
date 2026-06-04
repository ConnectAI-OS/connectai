// Linear connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw issue title / description / comments / labels / participant handles are listed in
// knownForbiddenStrings, so the harness proves synthesize-and-discard actually discarded them from
// the returned LakeRecords.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { LinearConnector, type LinearClient } from "../linear-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord.
const ISSUE_ID = "lin_issue_01HQ";
const ISSUE_IDENTIFIER = "ENG-742";
const RAW_TITLE = "Secret launch blocker for Acme";
const RAW_DESCRIPTION =
  "Dana Park reported that the private checkout migration is blocked by the escrow rollout.";
const RAW_COMMENT =
  "Evan Rao: dependency is still waiting on finance approval, ping me at evan@example.test.";
const RAW_LABEL = "private-customer-escalation";
const CREATOR_ID = "usr_dana";
const ASSIGNEE_ID = "usr_evan";

function fixtureClient(): LinearClient {
  return {
    async listIssues() {
      return ok({
        items: [
          {
            externalId: ISSUE_ID,
            identifier: ISSUE_IDENTIFIER,
            occurredAt: new Date("2026-06-01T18:00:00.000Z"),
            updatedAt: new Date("2026-06-02T12:30:00.000Z"),
            rawTitle: RAW_TITLE,
            rawDescription: RAW_DESCRIPTION,
            rawComments: [RAW_COMMENT],
            rawContext: {
              priority: 1,
              priorityLabel: "Urgent",
              estimate: 3,
              stateType: "started",
              projectId: "proj_payments",
              projectState: "started",
              cycleId: "cycle_42",
              cycleNumber: 42,
              teamId: "team_eng",
              labelNames: [RAW_LABEL],
            },
            participantHandles: [CREATOR_ID, ASSIGNEE_ID],
            permalink: "https://linear.app/acme/issue/ENG-742/secret-launch-blocker",
          },
        ],
        nextCursor: "2026-06-02T12:30:00.000Z",
      });
    },
    async viewer() {
      return ok("usr_viewer");
    },
  };
}

// A synthesizer that emits a non-verbatim derived line, never echoing provider text or handles.
const synthesize = () =>
  "Linear issue is urgent, in started workflow, tied to a project and cycle, with one unresolved dependency.";

runConnectorContractTests({
  makeConnector: () => new LinearConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "linear", reads: ["issue.item"], actions: [] },
  reads: [
    {
      name: "recent Linear issues",
      query: { kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_TITLE,
        RAW_DESCRIPTION,
        RAW_COMMENT,
        RAW_LABEL,
        CREATOR_ID,
        ASSIGNEE_ID,
        "Dana Park",
        "Evan Rao",
        "evan@example.test",
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "comment email leaked into derived",
      records: [
        {
          connectorId: "linear",
          kind: "issue.item",
          derived: "Issue comment from evan@example.test says finance approval is blocked.",
          breadcrumb: {
            provider: "LINEAR",
            externalId: ISSUE_ID,
            permalink: "https://linear.app/acme/issue/ENG-742/secret-launch-blocker",
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
