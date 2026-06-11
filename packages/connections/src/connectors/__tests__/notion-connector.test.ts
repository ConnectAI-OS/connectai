// Notion connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw page title / block text / author display names are listed in knownForbiddenStrings, so
// the harness proves synthesize-and-discard actually discarded them from the returned LakeRecords.

import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
import { NotionConnector, type NotionClient } from "../notion-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord.
const RAW_PAGE_TITLE = "Refund Policy Runbook";
const RAW_BLOCK_TEXT =
  "Owner Dana Park decided the refund window is 30 days. Evan Rao owns the rollout.";
const AUTHOR_NAME_A = "Dana Park";
const AUTHOR_NAME_B = "Evan Rao";
// Notion user ids (UUIDs): the ID-ONLY actor handles fed to hashParticipants(), never names / emails.
const ACTOR_ID_A = "11111111-2222-3333-4444-555555555555";
const ACTOR_ID_B = "66666666-7777-8888-9999-000000000000";
const PAGE_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const LAST_EDITED = "2026-05-31T18:04:22.000Z";

function fixtureClient(): NotionClient {
  return {
    async listPages() {
      return ok({
        items: [
          {
            externalId: PAGE_ID,
            occurredAt: new Date(LAST_EDITED),
            // title + block text: the transient raw the connector must synthesize then drop.
            rawText: `${RAW_PAGE_TITLE}\n${RAW_BLOCK_TEXT}`,
            // IDS ONLY (the no-email capability means no name / email is ever available to hash).
            participantHandles: [ACTOR_ID_A, ACTOR_ID_B],
            permalink: `https://www.notion.so/${PAGE_ID.replace(/-/g, "")}`,
          },
        ],
        nextCursor: LAST_EDITED,
      });
    },
    async retrieveSelf() {
      return ok("notion-bot");
    },
  };
}

// A synthesizer that emits a non-verbatim derived line (never echoes the raw title or block text).
const synthesize = () =>
  "Notion page states a refund-window policy and names an owner for the rollout.";

runConnectorContractTests({
  makeConnector: () => new NotionConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "notion", reads: ["document"], actions: [] },
  reads: [
    {
      name: "recent shared pages",
      query: { kind: "document", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_PAGE_TITLE,
        RAW_BLOCK_TEXT,
        AUTHOR_NAME_A,
        AUTHOR_NAME_B,
        ACTOR_ID_A,
        ACTOR_ID_B,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "author email leaked into derived",
      records: [
        {
          connectorId: "notion",
          kind: "document",
          derived: "Page last edited by dana@acme.example about the refund policy.",
          breadcrumb: {
            provider: "NOTION",
            externalId: PAGE_ID,
            permalink: `https://www.notion.so/${PAGE_ID.replace(/-/g, "")}`,
          },
          occurredAt: null,
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("NotionConnector.read (governed raw)", () => {
  it("emits the page rawText on rawChunks (recoverable) and NOWHERE else; lint passes raw-in-rawChunks but reds raw in derived", async () => {
    const connector = new NotionConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "document",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the block tree + title + property text ARE carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_PAGE_TITLE);
    expect(reconstructed).toContain(RAW_BLOCK_TEXT);
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw title / block text appear NOWHERE outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_PAGE_TITLE);
    expect(serializedNonRaw).not.toContain(RAW_BLOCK_TEXT);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], { knownForbiddenStrings: [RAW_PAGE_TITLE, RAW_BLOCK_TEXT] });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_BLOCK_TEXT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_BLOCK_TEXT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });
});
