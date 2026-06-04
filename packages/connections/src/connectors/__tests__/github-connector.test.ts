// GitHub connector contract test: the golden harness plus an offline fixture
// client. No network. The fixture's raw issue title, PR title, bodies, comments,
// review text, code diff, commit message, names, emails, and participant handles
// are listed in knownForbiddenStrings, so the harness proves reduce-and-discard.

import { err, ok } from "@connectai/result";
import { expect, it } from "vitest";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import {
  GitHubConnector,
  type GitHubClient,
  type GitHubSynthesize,
} from "../github-connector.js";

const RAW_ISSUE_TITLE = "Checkout crash for Maria Lopez";
const RAW_ISSUE_BODY =
  "Maria Lopez reports that checkout fails when billing@example.com is entered.";
const RAW_ISSUE_COMMENT =
  "Pat Nguyen says the blocker is the missing tax migration.";
const RAW_PR_TITLE = "Add tax migration and checkout retry";
const RAW_PR_BODY =
  "This pull request closes the checkout incident and mentions Maria Lopez.";
const RAW_REVIEW_TEXT =
  "Dana Park requested changes because calculateTax() copied the old branch.";
const RAW_CODE_DIFF = "+ const customerEmail = 'billing@example.com';";
const RAW_COMMIT_MESSAGE = "fix checkout tax path for Maria";
const RAW_AUTHOR_NAME = "Maria Lopez";
const RAW_REVIEWER_NAME = "Dana Park";
const RAW_EMAIL = "billing@example.com";
const ISSUE_AUTHOR_HANDLE = "U_issue_author_node";
const ISSUE_ASSIGNEE_HANDLE = "U_issue_assignee_node";
const PR_AUTHOR_HANDLE = "U_pr_author_node";
const PR_REVIEWER_HANDLE = "U_pr_reviewer_node";

function fixtureClient(): GitHubClient {
  return {
    async listItems() {
      return ok({
        items: [
          {
            externalId: "I_issue_node_123",
            occurredAt: new Date("2026-05-30T13:00:00.000Z"),
            updatedAt: new Date("2026-05-30T13:00:00.000Z"),
            rawText: `${RAW_ISSUE_TITLE}\n${RAW_ISSUE_BODY}\n${RAW_ISSUE_COMMENT}`,
            participantHandles: [ISSUE_AUTHOR_HANDLE, ISSUE_ASSIGNEE_HANDLE],
            permalink: "https://github.com/acme/app/issues/42",
            signals: {
              itemType: "issue",
              state: "open",
              prioritySignal: "high",
              blockerSignal: "blocked",
              staleSignal: "stale",
              commentCount: 4,
              reviewCommentCount: 0,
              requestedReviewerCount: 0,
              labelCount: 3,
              commitCount: 0,
              changedFileCount: 0,
              additionCount: 0,
              deletionCount: 0,
            },
          },
          {
            externalId: "PR_node_456",
            occurredAt: new Date("2026-05-31T15:00:00.000Z"),
            updatedAt: new Date("2026-05-31T15:00:00.000Z"),
            rawText: `${RAW_PR_TITLE}\n${RAW_PR_BODY}\n${RAW_REVIEW_TEXT}\n${RAW_CODE_DIFF}\n${RAW_COMMIT_MESSAGE}`,
            participantHandles: [PR_AUTHOR_HANDLE, PR_REVIEWER_HANDLE],
            permalink: "https://github.com/acme/app/pull/77",
            signals: {
              itemType: "pull_request",
              state: "merged",
              prioritySignal: "medium",
              blockerSignal: "not_blocked",
              staleSignal: "recent",
              commentCount: 2,
              reviewCommentCount: 6,
              requestedReviewerCount: 1,
              labelCount: 2,
              commitCount: 3,
              changedFileCount: 5,
              additionCount: 120,
              deletionCount: 18,
            },
          },
        ],
        nextCursor: "2026-05-31T15:00:00.000Z",
      });
    },
    async probe() {
      return ok("github-installation");
    },
  };
}

const synthesize: GitHubSynthesize = ({ signals }) => {
  const typeLabel = signals.itemType === "pull_request" ? "pull request" : "issue";
  return `GitHub ${typeLabel} has state ${signals.state}, priority ${signals.prioritySignal}, blocker signal ${signals.blockerSignal}, freshness ${signals.staleSignal}, ${signals.labelCount} label signal(s), ${signals.commentCount} discussion comment(s), ${signals.reviewCommentCount} review comment(s), and ${signals.requestedReviewerCount} requested reviewer signal(s).`;
};

const knownForbiddenStrings = [
  RAW_ISSUE_TITLE,
  RAW_ISSUE_BODY,
  RAW_ISSUE_COMMENT,
  RAW_PR_TITLE,
  RAW_PR_BODY,
  RAW_REVIEW_TEXT,
  RAW_CODE_DIFF,
  RAW_COMMIT_MESSAGE,
  RAW_AUTHOR_NAME,
  RAW_REVIEWER_NAME,
  RAW_EMAIL,
  ISSUE_AUTHOR_HANDLE,
  ISSUE_ASSIGNEE_HANDLE,
  PR_AUTHOR_HANDLE,
  PR_REVIEWER_HANDLE,
];

runConnectorContractTests({
  makeConnector: () => new GitHubConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "github", reads: ["issue.item"], actions: [] },
  reads: [
    {
      name: "recent issue and pull request signals",
      query: {
        kind: "issue.item",
        workspaceId: "w1",
        providerAccountId: "a1",
        window: { limit: 10 },
      },
      knownForbiddenStrings,
      minRecords: 2,
    },
  ],
  negativePrivacyCases: [
    {
      name: "raw email leaked into derived",
      records: [
        {
          connectorId: "github",
          kind: "issue.item",
          derived: "Checkout issue mentions billing@example.com.",
          breadcrumb: {
            provider: "GITHUB",
            externalId: "I_issue_node_123",
            permalink: "https://github.com/acme/app/issues/42",
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
    {
      name: "raw issue title leaked into derived",
      records: [
        {
          connectorId: "github",
          kind: "issue.item",
          derived: `Issue title copied: ${RAW_ISSUE_TITLE}`,
          breadcrumb: {
            provider: "GITHUB",
            externalId: "I_issue_node_123",
            permalink: "https://github.com/acme/app/issues/42",
          },
          occurredAt: null,
        },
      ],
      expectRule: "VERBATIM_LEAK",
      knownForbiddenStrings: [RAW_ISSUE_TITLE],
    },
  ],
});

it("omits GitHub permalinks from durable breadcrumbs", async () => {
  const connector = new GitHubConnector({ client: fixtureClient(), synthesize });
  const result = await connector.read({
    kind: "issue.item",
    workspaceId: "w1",
    providerAccountId: "a1",
    window: { limit: 10 },
  });

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.records).toHaveLength(2);
  for (const record of result.data.records) {
    expect(record.breadcrumb.permalink).toBeUndefined();
  }
});

it("keeps transient GitHub installation token failures as ERROR health verdicts", async () => {
  const connector = new GitHubConnector({
    client: {
      async listItems() {
        return ok({ items: [] });
      },
      async probe() {
        return err({
          code: "GITHUB_INSTALLATION_TOKEN_FAILED",
          message: "GitHub installation token request failed.",
          statusHint: 502,
        });
      },
    },
  });

  const result = await connector.healthCheck();

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.state).toBe("ERROR");
});

it("keeps GitHub App token rate limits as ERROR health verdicts", async () => {
  const connector = new GitHubConnector({
    client: {
      async listItems() {
        return ok({ items: [] });
      },
      async probe() {
        return err({
          code: "GITHUB_RATE_LIMITED",
          message: "GitHub installation token endpoint returned 403.",
          statusHint: 403,
        });
      },
    },
  });

  const result = await connector.healthCheck();

  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.data.state).toBe("ERROR");
});
