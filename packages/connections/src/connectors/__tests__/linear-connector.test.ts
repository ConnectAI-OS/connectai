// Linear connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw issue title / description / comments / labels / participant handles are listed in
// knownForbiddenStrings, so the harness proves none of them leak into any NON-rawChunks field of the
// returned LakeRecords. A separate governed-raw block proves the human-readable raw (title +
// description + comment bodies) IS carried durably, but ONLY on rawChunks (database rules section 2).

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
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

describe("LinearConnector.read (governed raw)", () => {
  it("emits the issue title + description + comment bodies on rawChunks (recoverable) and NOWHERE else; lint passes raw-in-rawChunks but reds raw in derived", async () => {
    const connector = new LinearConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the issue title / description / comment bodies ARE carried durably, but ONLY on
    // rawChunks (database rules section 2, allowed durable: chunked raw provider content).
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_TITLE);
    expect(reconstructed).toContain(RAW_DESCRIPTION);
    expect(reconstructed).toContain(RAW_COMMENT);
    // seq is contiguous from 0.
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw title / description / comment body / email appear NOWHERE outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_TITLE);
    expect(serializedNonRaw).not.toContain(RAW_DESCRIPTION);
    expect(serializedNonRaw).not.toContain(RAW_COMMENT);
    expect(serializedNonRaw).not.toContain("evan@example.test");
    // The participant user ids (CREATOR_ID / ASSIGNEE_ID) appear nowhere: only the opaque digest
    // survives. (ISSUE_ID is intentionally NOT asserted-absent: it is the allowed breadcrumb
    // externalId, the episode-unit id, not a forbidden per-message id.)
    expect(serializedNonRaw).not.toContain(CREATOR_ID);
    expect(serializedNonRaw).not.toContain(ASSIGNEE_ID);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_TITLE, RAW_DESCRIPTION, RAW_COMMENT],
    });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_COMMENT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_COMMENT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });
});
