import { beforeEach, describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import type { Connector } from "@connectai/connectors-core";

const linearConnector = {
  capabilities: () => ({
    connectorId: "linear",
    provider: "LINEAR",
    reads: ["issue.item"],
    actions: [],
    scopes: ["read"],
  }),
  read: vi.fn(),
  act: vi.fn(),
  healthCheck: vi.fn(),
} as unknown as Connector;

const buildLinearConnector = vi.fn(async () => ok({ registry: {}, linear: linearConnector }));

vi.mock("../linear/server.js", () => ({ buildLinearConnector }));

describe("resolveLiveConnector Linear wiring", () => {
  beforeEach(() => {
    buildLinearConnector.mockClear();
  });

  it("maps ExternalProvider.LINEAR to connector id linear and read kind issue.item", async () => {
    const { resolveLiveConnector } = await import("../resolve-live-connector.js");

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "pa1",
      provider: "LINEAR" as never,
      fetcher: (async () => new Response("{}")) as typeof fetch,
    });

    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.data.connectorId).toBe("linear");
      expect(resolved.data.readKind).toBe("issue.item");
      expect(resolved.data.connector).toBe(linearConnector);
    }
    expect(buildLinearConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        providerAccountId: "pa1",
      }),
    );
  });
});
