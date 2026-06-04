// Slack connector contract test: the golden harness plus an offline fixture client. No network. The
// fixture's raw message text / author handles are listed in knownForbiddenStrings, so the harness
// proves synthesize-and-discard actually discarded them from the returned LakeRecords.

import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { SlackConnector, type SlackClient } from "../slack-connector.js";

// Raw values the connector consumes transiently. None may appear in any returned LakeRecord.
const RAW_MESSAGE_TEXT =
  "Dana Park: can we ship the billing fix today? Evan Rao: yes, I will own the rollout.";
const HANDLE_A = "U01DANA";
const HANDLE_B = "U02EVAN";
const CHANNEL_ID = "C0123";
const THREAD_TS = "1717290000.000100";

function fixtureClient(): SlackClient {
  return {
    async listThreads() {
      return ok({
        items: [
          {
            externalId: `${CHANNEL_ID}:${THREAD_TS}`,
            occurredAt: new Date(Number.parseFloat(THREAD_TS) * 1000),
            rawText: `${RAW_MESSAGE_TEXT} Summary: the team decided to ship the billing fix today.`,
            participantHandles: [HANDLE_A, HANDLE_B],
            permalink: `https://acme.slack.com/archives/${CHANNEL_ID}/p1717290000000100`,
          },
        ],
        nextCursor: JSON.stringify({ channels: { [CHANNEL_ID]: { lastTs: THREAD_TS } } }),
      });
    },
    async authTest() {
      return ok("T0TEAM");
    },
  };
}

// A synthesizer that emits a non-verbatim derived line (never echoes the raw message text or handles).
const synthesize = () => "Channel thread reached a decision about shipping a billing fix and an owner.";

runConnectorContractTests({
  makeConnector: () => new SlackConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "slack", reads: ["chat.thread"], actions: [] },
  reads: [
    {
      name: "recent channel threads",
      query: { kind: "chat.thread", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: ["Dana Park", "Evan Rao", HANDLE_A, HANDLE_B, RAW_MESSAGE_TEXT],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "member email leaked into derived",
      records: [
        {
          connectorId: "slack",
          kind: "chat.thread",
          derived: "Thread started by dana@acme.example about the billing fix.",
          breadcrumb: {
            provider: "SLACK",
            externalId: `${CHANNEL_ID}:${THREAD_TS}`,
            permalink: `https://acme.slack.com/archives/${CHANNEL_ID}/p1717290000000100`,
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
