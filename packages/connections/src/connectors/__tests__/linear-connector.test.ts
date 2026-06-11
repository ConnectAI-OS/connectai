// Linear connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw issue title / description / comments / labels / participant handles are listed in
// knownForbiddenStrings, so the harness proves none of them leak into any NON-rawChunks field of the
// returned LakeRecords. A separate governed-raw block proves the human-readable raw (title +
// description + comment bodies) IS carried durably, but ONLY on rawChunks (database rules section 2),
// asserts rawChunks is an empty array for an empty issue, and a final block drives the connector over
// the REAL GraphQL transport (createLinearTransport over a fixture fetcher) to prove the transport
// raw-assembler, not an injected rawText, populates the recoverable rawChunks.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { LinearConnector, type LinearClient } from "../linear-connector.js";
import { createLinearTransport } from "../linear/transport.js";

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
          rawChunks: [],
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

  it("emits an empty rawChunks array for an issue with no title/description/comment body", async () => {
    // An empty issue (no human-readable raw) now carries an empty rawChunks array; the key is always present.
    const emptyClient: LinearClient = {
      async listIssues() {
        return ok({
          items: [
            {
              externalId: "lin_empty_01",
              identifier: "ENG-0",
              occurredAt: new Date("2026-06-01T00:00:00.000Z"),
              updatedAt: new Date("2026-06-01T00:00:00.000Z"),
              rawTitle: "",
              rawDescription: null,
              rawComments: [],
              rawContext: { priority: 0, stateType: "backlog", labelNames: [] },
              participantHandles: ["usr_only"],
              permalink: "https://linear.app/acme/issue/ENG-0/untitled",
            },
          ],
        });
      },
      async viewer() {
        return ok("usr_viewer");
      },
    };
    const connector = new LinearConnector({ client: emptyClient, synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    expect(record.rawChunks).toEqual([]);
    // The opaque participant digest still survives; no raw is fabricated.
    expect(record.participantsHash).toBeDefined();
  });
});

describe("LinearConnector.read over the real transport (rawChunks not bypassed)", () => {
  it("the real GraphQL transport feeds recoverable rawChunks end to end", async () => {
    // This proves the TRANSPORT raw-assembler (the GraphQL response -> LinearIssue mapping) is what
    // populates rawChunks, not an injected rawText. The sibling-review class (zero coverage on the
    // actual raw-extraction code, a fixture that fed synthetic rawText) is closed here: the connector
    // consumes a LinearClient built by createLinearTransport over a fixture fetcher, and the planted
    // title / description / comment body must reconstruct from rawChunks.
    const RT_TITLE = "Transport assembled blocker title";
    const RT_DESCRIPTION = "Transport assembled description that must reach rawChunks.";
    const RT_COMMENT = "Transport assembled comment body with detail.";
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          data: {
            issues: {
              nodes: [
                {
                  id: "issue_rt_1",
                  identifier: "ENG-900",
                  title: RT_TITLE,
                  description: RT_DESCRIPTION,
                  createdAt: "2026-06-01T10:00:00.000Z",
                  updatedAt: "2026-06-02T12:30:00.000Z",
                  url: "https://linear.app/acme/issue/ENG-900/transport-assembled-blocker-title",
                  priority: 2,
                  priorityLabel: "High",
                  estimate: 3,
                  creator: { id: "usr_rt_creator" },
                  assignee: { id: "usr_rt_assignee" },
                  team: { id: "team_eng" },
                  state: { id: "state_started", type: "started" },
                  project: { id: "project_x", status: { type: "started" } },
                  cycle: { id: "cycle_1", number: 7 },
                  labels: { nodes: [{ name: "rt-escalation" }] },
                  comments: {
                    nodes: [{ body: RT_COMMENT, user: { id: "usr_rt_commenter" }, externalUser: null }],
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const client = createLinearTransport({ accessToken: "lin-oauth-token", fetcher });
    const connector = new LinearConnector({ client, synthesize });
    const result = await connector.read({
      kind: "issue.item",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    expect(record.rawChunks).toBeDefined();
    expect(record.rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = record.rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RT_TITLE);
    expect(reconstructed).toContain(RT_DESCRIPTION);
    expect(reconstructed).toContain(RT_COMMENT);
    record.rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The transport-sourced raw appears ONLY on rawChunks: not in derived/breadcrumb, and the
    // participant ids / comment-author handle stay inside the opaque digest.
    const { rawChunks, ...nonRaw } = record;
    void rawChunks;
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RT_TITLE);
    expect(serializedNonRaw).not.toContain(RT_DESCRIPTION);
    expect(serializedNonRaw).not.toContain(RT_COMMENT);
    expect(serializedNonRaw).not.toContain("usr_rt_creator");
    expect(serializedNonRaw).not.toContain("usr_rt_commenter");
    // The lint over the fully transport-built record stays green with the raw bodies as forbidden
    // outside rawChunks.
    expect(
      lintLakeRecords([record], {
        knownForbiddenStrings: [RT_TITLE, RT_DESCRIPTION, RT_COMMENT],
      }),
    ).toHaveLength(0);
  });
});
