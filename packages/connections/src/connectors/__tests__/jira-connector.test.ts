// Jira connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw issue summary, description, comment text, display names, emails, and account ids are
// listed in knownForbiddenStrings so the harness proves they NEVER leak OUTSIDE the governed rawChunks
// carrier. Under GOVERNED-RAW (database rules section 2) the issue summary + description + comment
// bodies ARE durably carried, but ONLY on rawChunks; the governed-raw describe block below proves that
// substrate is recoverable and confined.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import {
  JiraConnector,
  JIRA_DEFAULT_SCOPES,
  type JiraClient,
  type JiraIssueFacts,
} from "../jira-connector.js";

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
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("Jira health probe scopes", () => {
  it("requests the granular scopes required by /rest/api/3/myself", () => {
    expect(JIRA_DEFAULT_SCOPES).toEqual(
      expect.arrayContaining([
        "read:application-role:jira",
        "read:group:jira",
        "read:user:jira",
        "read:avatar:jira",
      ]),
    );
  });
});

describe("JiraConnector.read (governed raw)", () => {
  it("emits the issue summary + description + comment bodies on rawChunks (recoverable) and NOWHERE else; lint passes raw-in-rawChunks but reds raw in derived", async () => {
    const connector = new JiraConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the issue summary + description + comment text ARE carried durably, but ONLY on
    // rawChunks. The substrate is recoverable (a planted issue + comment substring reconstructs) and
    // seq is contiguous from 0.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_SUMMARY);
    expect(reconstructed).toContain(RAW_COMMENT);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw summary / description / comment / display names / emails appear NOWHERE outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_SUMMARY);
    expect(serializedNonRaw).not.toContain(RAW_DESCRIPTION);
    expect(serializedNonRaw).not.toContain(RAW_COMMENT);
    expect(serializedNonRaw).not.toContain(EMAIL_A);
    expect(serializedNonRaw).not.toContain(ACCOUNT_A);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_SUMMARY, RAW_DESCRIPTION, RAW_COMMENT, EMAIL_A, ACCOUNT_A],
    });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_COMMENT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_COMMENT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });

  it("the SHIPPED default synthesize (no injected synthesize) emits a raw-free derived line", async () => {
    // Every other test injects a custom synthesize, so defaultSynthesize (jira-connector.ts) was never
    // exercised. This drives the connector with NO synthesize, so the shipped default path runs over a
    // fixture whose rawText carries known summary / description / comment substrings, and asserts the
    // derived contains NONE of them. (Same class as the Stripe/QuickBooks amount-in-derived bug: prove
    // the default path is raw-free. Jira has no amounts; the leak surface is body text.)
    const connector = new JiraConnector({ client: fixtureClient() });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // The default-synthesized derived is non-empty and uses only the issue key + facts enums/counts.
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.derived).toContain(ISSUE_KEY);
    expect(record.derived).toContain(facts.statusCategory);
    expect(record.derived).toContain(facts.priorityBand);

    // ...and carries NONE of the raw body substrings (summary / description / comment / names / emails).
    for (const raw of [
      RAW_SUMMARY,
      RAW_DESCRIPTION,
      RAW_COMMENT,
      DISPLAY_NAME_A,
      DISPLAY_NAME_B,
      EMAIL_A,
      EMAIL_B,
      ACCOUNT_A,
      ACCOUNT_B,
    ]) {
      expect(record.derived).not.toContain(raw);
    }

    // The raw body is still carried durably, but ONLY on rawChunks (governed-raw invariant holds on
    // the default path too); the lint passes the default-synthesized record.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.map((c) => c.text).join("")).toContain(RAW_SUMMARY);
    const serializedNonRaw = JSON.stringify(nonRaw);
    for (const raw of [RAW_SUMMARY, RAW_DESCRIPTION, RAW_COMMENT, EMAIL_A, ACCOUNT_A]) {
      expect(serializedNonRaw).not.toContain(raw);
    }
    const clean = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_SUMMARY, RAW_DESCRIPTION, RAW_COMMENT, EMAIL_A, ACCOUNT_A],
    });
    expect(clean).toHaveLength(0);
  });

  it("emits an empty rawChunks array for an issue with no body text (no empty carrier)", async () => {
    const emptyIssueClient: JiraClient = {
      async listIssues() {
        return ok({
          items: [
            {
              externalId: ISSUE_ID,
              issueKey: ISSUE_KEY,
              occurredAt: new Date("2026-06-03T15:30:00.000Z"),
              // Whitespace-only assembled raw: no summary, no description, no comments.
              rawText: "   \n  ",
              participantHandles: [ACCOUNT_A],
              permalink: `https://acme.atlassian.net/browse/${ISSUE_KEY}`,
              facts,
            },
          ],
        });
      },
      async getMyself() {
        return ok("5b10a2844c20165700self00");
      },
    };
    const connector = new JiraConnector({ client: emptyIssueClient, synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    expect(record.rawChunks).toEqual([]);
    expect(Object.prototype.hasOwnProperty.call(record, "rawChunks")).toBe(true);
    // The derived work-item facts still ride along even when there is no raw body.
    expect(record.derived.length).toBeGreaterThan(0);
  });
});
