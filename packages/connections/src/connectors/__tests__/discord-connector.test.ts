import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { DiscordConnector, type DiscordClient } from "../discord-connector.js";

const RAW_MESSAGE_TEXT =
  "Mira Chen: customers keep asking for SSO. Omar Lee: I will prioritize the enterprise plan.";
const AUTHOR_A = "discord-user-1001";
const AUTHOR_B = "discord-user-1002";
const DISPLAY_NAME_A = "Mira Chen";
const DISPLAY_NAME_B = "Omar Lee";

function fixtureClient(): DiscordClient {
  return {
    async listThreads() {
      return ok({
        items: [
          {
            externalId: "guild-1:channel-2:thread-3",
            occurredAt: new Date("2026-06-04T16:00:00.000Z"),
            rawText: RAW_MESSAGE_TEXT,
            participantHandles: [AUTHOR_A, AUTHOR_B],
            permalink:
              "https://discord.com/channels/guild-1/channel-2/thread-3",
            messageCount: 2,
            lastMessageDirection: "INBOUND",
          },
        ],
        nextCursor: "discord-channel-2-message-3",
      });
    },
    async healthCheck() {
      return ok("discord-user-oauth");
    },
  };
}

const synthesize = () =>
  "Discord thread identifies repeated SSO demand and an owner for enterprise prioritization.";

runConnectorContractTests({
  makeConnector: () => new DiscordConnector({ client: fixtureClient(), synthesize }),
  expect: { connectorId: "discord", reads: ["chat.thread"], actions: [] },
  reads: [
    {
      name: "guild channel threads",
      query: { kind: "chat.thread", workspaceId: "w1", providerAccountId: "a1" },
      knownForbiddenStrings: [
        RAW_MESSAGE_TEXT,
        AUTHOR_A,
        AUTHOR_B,
        DISPLAY_NAME_A,
        DISPLAY_NAME_B,
      ],
      minRecords: 1,
    },
  ],
  negativePrivacyCases: [
    {
      name: "Discord member email leaked into derived",
      records: [
        {
          connectorId: "discord",
          kind: "chat.thread",
          derived: "Thread started by mira@example.com about SSO demand.",
          breadcrumb: {
            provider: "DISCORD",
            externalId: "guild-1:channel-2:thread-3",
            permalink: "https://discord.com/channels/guild-1/channel-2/thread-3",
          },
          occurredAt: null,
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});
