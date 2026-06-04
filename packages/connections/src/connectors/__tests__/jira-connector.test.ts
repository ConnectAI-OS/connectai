// Jira connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw issue summary, description, comment text, display names, emails, and account ids are
// listed in knownForbiddenStrings so the harness proves synthesize-and-discard dropped them.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { JiraConnector, type JiraClient, type JiraIssueFacts } from "../jira-connector.js";

const ISSUE_KEY = "ENG-42";
const ISSUE_ID = "cloud-123:10042";
const RAW_SUMMARY = "Checkout regression blocks beta launch";
const RAW_DESCRIPTION = "Dana Park wrote that card payments fail on the hosted checkout page.";
const RAW_COMMENT = "Evan Rao decided to freeze rollout until the gateway test passes.";
const DISPLAY_NAME_A = "Dana Park";
const DISPLAY_NAME_B = "Evan Rao";
const EMAIL_A = "dana@acme.example";
const EMAIL_B = "evan@acme.example";
const ACCOUNT_A = "5b10a2844c20165700aaa111";
const ACCOUNT_B = "5b10a2844c20165700bbb222";

const facts: JiraIssueFacts = {
  statusCategory: "IN_PROGRESS",
  priorityBand: "BLOCKER",
  blocker: true,
  sprintState: "ACTIVE",
  epicExternalId: "ENG-7",
  commentCount: 1,
  issueType: "BUG",
};

function fixtureClient(): JiraClient {
  return {
    async listIssues() {
      return ok({
        items: [
          {
            externalId: ISSUE_ID,
            issueKey: ISSUE_KEY,
            occurredAt: new Date("2026-06-03T15:30:00.000Z"),
            rawText: [
              RAW_SUMMARY,
              RAW_DESCRIPTION,
              RAW_COMMENT,
              DISPLAY_NAME_A,
              DISPLAY_NAME_B,
              EMAIL_A,
              EMAIL_B,
            ].join("\n"),
            participantHandles: [ACCOUNT_A, ACCOUNT_B],
            permalink: `https://acme.atlassian.net/browse/${ISSUE_KEY}`,
            facts,
          },
        ],
        nextCursor: "2026-06-03T15:30:00.000Z",
      });
    },
    async getMyself() {
      return ok("5b10a2844c20165700self00");
    },
  };
}

const synthesize = ({ issueKey, facts: inputFacts }: { issueKey: string; facts: JiraIssueFacts }) =>
  [
    `Jira issue ${issueKey} records a blocker in active sprint work.`,
    `Status category ${inputFacts.statusCategory}.`,
    `Priority band ${inputFacts.priorityBand}.`,
    "Decision fact: rollout is blocked until validation passes.",
  ].join(" ");

runConnectorContractTests({
  makeConnector: () => new JiraConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "jira", reads: ["issue.item"], actions: [] },
  reads: [
    {
      name: "recent issue tracker items",
      query: { kind: "issue.item", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_SUMMARY,
        RAW_DESCRIPTION,
        RAW_COMMENT,
        DISPLAY_NAME_A,
        DISPLAY_NAME_B,
        EMAIL_A,
        EMAIL_B,
        ACCOUNT_A,
        ACCOUNT_B,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "comment author email leaked into derived",
      records: [
        {
          connectorId: "jira",
          kind: "issue.item",
          derived: "Issue comment from dana@acme.example says checkout is blocked.",
          breadcrumb: {
            provider: "JIRA",
            externalId: ISSUE_ID,
            permalink: `https://acme.atlassian.net/browse/${ISSUE_KEY}`,
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
