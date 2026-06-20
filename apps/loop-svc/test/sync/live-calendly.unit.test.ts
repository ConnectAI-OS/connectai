// Unit: buildLiveSyncEffects chooses the correct synthesizer shape per live connector.
//
// Calendly uses event+invitee structured input, not the connector-platform { text } input that
// Granola / Slack / Notion use. This pins the review finding: CALENDLY must pass
// { calendlySynthesize } into resolveLiveConnector so real sync does not fall back to the
// body-free default.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import type { Connector } from "@connectai/connectors-core";

const mocks = vi.hoisted(() => ({
  resolveLiveConnector: vi.fn(),
  buildServerConnectors: vi.fn(),
  buildBrainSinks: vi.fn(),
  dispatchLLMCall: vi.fn(),
  embed: vi.fn(),
}));

vi.mock("@connectai/database", () => ({
  runWithWorkspace: async (_workspaceId: string, fn: () => unknown) => fn(),
}));

vi.mock("@connectai/connections", () => ({
  resolveLiveConnector: mocks.resolveLiveConnector,
  buildServerConnectors: mocks.buildServerConnectors,
}));

vi.mock("@connectai/inference", () => ({
  dispatchLLMCall: mocks.dispatchLLMCall,
  embed: mocks.embed,
}));

vi.mock("../../../api/src/application/services/ingest/brain-sinks.js", () => ({
  buildBrainSinks: mocks.buildBrainSinks,
}));

import { buildLiveSyncEffects } from "../../src/sync/live.js";

function fakeConnector(): Connector {
  return {
    capabilities: () => ({ connectorId: "calendly", provider: "CALENDLY", reads: [], actions: [], scopes: [] }),
    read: vi.fn(),
    act: vi.fn(),
    healthCheck: vi.fn(),
  } as unknown as Connector;
}

function prismaWithConnectorKey(key: string) {
  return {
    connection: {
      findFirst: vi.fn(async () => ({ status: "READY", connectorType: { key } })),
    },
    providerAccount: {
      findFirst: vi.fn(async () => ({ id: `pa-${key}` })),
    },
  };
}

describe("buildLiveSyncEffects live connector synthesizers", () => {
  beforeEach(() => {
    mocks.resolveLiveConnector.mockReset();
    mocks.buildServerConnectors.mockReset();
    mocks.buildBrainSinks.mockReset().mockReturnValue({});
    mocks.dispatchLLMCall.mockReset();
    mocks.embed.mockReset();
  });

  it("passes calendlySynthesize, not textSynthesize, for CALENDLY sync", async () => {
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "calendly", readKind: "calendar.event", connector: fakeConnector() }),
    );

    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("calendly") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });

    expect(result.ok).toBe(true);
    expect(mocks.resolveLiveConnector).toHaveBeenCalledTimes(1);
    const call = mocks.resolveLiveConnector.mock.calls[0]![0];
    expect(call.provider).toBe("CALENDLY");
    expect(call.synthesizers.calendlySynthesize).toEqual(expect.any(Function));
    expect(call.synthesizers.textSynthesize).toBeUndefined();
  });

  it("keeps textSynthesize for Slack sync", async () => {
    mocks.resolveLiveConnector.mockResolvedValue(
      ok({ connectorId: "slack", readKind: "chat.thread", connector: fakeConnector() }),
    );

    const result = await buildLiveSyncEffects({
      prisma: prismaWithConnectorKey("slack") as never,
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });

    expect(result.ok).toBe(true);
    const call = mocks.resolveLiveConnector.mock.calls[0]![0];
    expect(call.provider).toBe("SLACK");
    expect(call.synthesizers.textSynthesize).toEqual(expect.any(Function));
    expect(call.synthesizers.calendlySynthesize).toBeUndefined();
  });
});
