import { beforeEach, describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import type { Connector } from "@connectai/connectors-core";

const hubspotConnector = {
  capabilities: () => ({
    connectorId: "hubspot",
    provider: "HUBSPOT",
    reads: ["crm.record"],
    actions: [],
    scopes: ["oauth", "crm.objects.deals.read"],
  }),
  read: vi.fn(),
  act: vi.fn(),
  healthCheck: vi.fn(),
} as unknown as Connector;

type BuildHubSpotConnectorArgs = {
  workspaceId: string;
  providerAccountId: string;
  synthesize?: (input: {
    deal: {
      stage: string | null;
      pipeline: string | null;
      amountClass: string;
      closeTiming: string;
      ownerAssigned: boolean;
      companyAssociationCount: number;
      contactAssociationCount: number;
      recentEngagementSignal: string;
      salesActivityCount: number | null;
      contactedCount: number | null;
      stalled: boolean;
      updatedAt: Date | null;
    };
  }) => Promise<string>;
};

const buildHubSpotConnector = vi.fn(async (_args: BuildHubSpotConnectorArgs) =>
  ok({ registry: {}, hubspot: hubspotConnector }),
);

vi.mock("../hubspot/server.js", () => ({ buildHubSpotConnector }));

describe("resolveLiveConnector HubSpot wiring", () => {
  beforeEach(() => {
    buildHubSpotConnector.mockClear();
  });

  it("maps ExternalProvider.HUBSPOT to connector id hubspot and read kind crm.record", async () => {
    const { resolveLiveConnector } = await import("../resolve-live-connector.js");

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "pa1",
      provider: "HUBSPOT" as never,
      fetcher: (async () => new Response("{}")) as typeof fetch,
    });

    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.data.connectorId).toBe("hubspot");
      expect(resolved.data.readKind).toBe("crm.record");
      expect(resolved.data.connector).toBe(hubspotConnector);
    }
    expect(buildHubSpotConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        providerAccountId: "pa1",
      }),
    );
  });

  it("adapts privacy-safe CRM signal context into the generic text synthesizer", async () => {
    const synthesizedTexts: string[] = [];
    const textSynthesize = async (input: { text: string }): Promise<string> => {
      synthesizedTexts.push(input.text);
      return "derived HubSpot CRM summary";
    };
    const { resolveLiveConnector } = await import("../resolve-live-connector.js");

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "pa1",
      provider: "HUBSPOT" as never,
      fetcher: (async () => new Response("{}")) as typeof fetch,
      synthesizers: { textSynthesize },
    });

    expect(resolved.ok).toBe(true);
    const buildArgs = buildHubSpotConnector.mock.calls[0]![0]!;
    expect(buildArgs.synthesize).toEqual(expect.any(Function));
    if (!buildArgs.synthesize) {
      throw new Error("expected HubSpot synthesize adapter");
    }

    await buildArgs.synthesize({
      deal: {
        stage: "contractsent",
        pipeline: "default",
        amountClass: "large",
        closeTiming: "next_30_days",
        ownerAssigned: true,
        companyAssociationCount: 1,
        contactAssociationCount: 2,
        recentEngagementSignal: "stale",
        salesActivityCount: 4,
        contactedCount: 2,
        stalled: true,
        updatedAt: new Date("2026-05-20T12:00:00.000Z"),
      },
    });

    expect(synthesizedTexts).toHaveLength(1);
    const text = synthesizedTexts[0]!;
    expect(text).toContain("CRM record type: deal");
    expect(text).toContain("Deal stage id: contractsent");
    expect(text).toContain("Amount class: large");
    expect(text).toContain("Close timing: next_30_days");
    expect(text).toContain("Associated contact count: 2");
    expect(text).toContain("Engagement signal: stale");
    expect(text).toContain("Stalled: true");
  });
});
