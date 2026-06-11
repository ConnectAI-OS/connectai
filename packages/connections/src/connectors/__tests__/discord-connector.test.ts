import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import { runConnectorContractTests } from "@connectai/connector-factory/harness";
import { lintLakeRecords } from "@connectai/connector-factory";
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
          rawChunks: [],
        },
      ],
      expectRule: "CONTAINS_EMAIL",
    },
  ],
});

describe("DiscordConnector.read (governed raw)", () => {
  it("emits the channel message content on rawChunks (recoverable) and NOWHERE else", async () => {
    const connector = new DiscordConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "chat.thread",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;

    // GOVERNED-RAW: the message text IS carried durably, but ONLY on rawChunks.
    const { rawChunks, ...nonRaw } = record;
    expect(rawChunks).toBeDefined();
    expect(rawChunks!.length).toBeGreaterThanOrEqual(1);
    const reconstructed = rawChunks!.map((c) => c.text).join("");
    expect(reconstructed).toContain(RAW_MESSAGE_TEXT);
    expect(reconstructed).toContain(DISPLAY_NAME_A);
    // seq is contiguous from 0.
    rawChunks!.forEach((c, i) => expect(c.seq).toBe(i));

    // The raw message text / author handles / display names appear NOWHERE outside rawChunks.
    const serializedNonRaw = JSON.stringify(nonRaw);
    expect(serializedNonRaw).not.toContain(RAW_MESSAGE_TEXT);
    expect(serializedNonRaw).not.toContain(DISPLAY_NAME_A);
    expect(serializedNonRaw).not.toContain(AUTHOR_A);
    expect(serializedNonRaw).not.toContain(AUTHOR_B);

    // The lint PASSES the governed-raw record (raw only in rawChunks)...
    const clean = lintLakeRecords([record], {
      knownForbiddenStrings: [RAW_MESSAGE_TEXT, AUTHOR_A, AUTHOR_B, DISPLAY_NAME_A, DISPLAY_NAME_B],
    });
    expect(clean).toHaveLength(0);
    // ...but REDS raw planted into derived (negative control).
    const leaked = { ...record, derived: `Leaked: ${RAW_MESSAGE_TEXT}` };
    const violations = lintLakeRecords([leaked], { knownForbiddenStrings: [RAW_MESSAGE_TEXT] });
    expect(violations.map((v) => v.rule)).toContain("VERBATIM_LEAK");
    expect(violations.some((v) => v.field === "derived")).toBe(true);
  });

  it("emits an EMPTY rawChunks array (and still a derived record) when the thread carries no message text", async () => {
    const emptyClient: DiscordClient = {
      async listThreads() {
        return ok({
          items: [
            {
              externalId: "guild-1:channel-2:thread-empty",
              occurredAt: new Date("2026-06-04T16:00:00.000Z"),
              rawText: "   \n  ", // whitespace-only: windowRawText must yield no chunks
              participantHandles: [AUTHOR_A, AUTHOR_B],
              permalink: "https://discord.com/channels/guild-1/channel-2/thread-empty",
              messageCount: 0,
            },
          ],
        });
      },
      async healthCheck() {
        return ok("discord-user-oauth");
      },
    };
    const connector = new DiscordConnector({ client: emptyClient, synthesize });
    const result = await connector.read({
      kind: "chat.thread",
      workspaceId: "w1",
      providerAccountId: "a1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const record = result.data.records[0]!;
    // No message text -> rawChunks is an empty array now (the key is always present).
    expect(record.rawChunks).toEqual([]);
    // The derived record is still produced (synthesized), with breadcrumb + opaque handle intact.
    expect(record.derived.length).toBeGreaterThan(0);
    expect(record.breadcrumb.externalId).toBe("guild-1:channel-2:thread-empty");
    expect(typeof record.participantsHash).toBe("string");
    expect(JSON.stringify(record)).not.toContain(AUTHOR_A);
  });

  it("rejects an unsupported read kind without touching the client", async () => {
    const connector = new DiscordConnector({ client: fixtureClient(), synthesize });
    const result = await connector.read({
      kind: "email.thread",
      workspaceId: "w1",
      providerAccountId: "a1",
    } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("DISCORD_READ_KIND_UNSUPPORTED");
  });
});
