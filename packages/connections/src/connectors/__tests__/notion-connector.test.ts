// Notion connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw page title / block text / author display names are listed in knownForbiddenStrings, so
// the harness proves synthesize-and-discard actually discarded them from the returned LakeRecords.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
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
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
