import { describe, it, expect } from "vitest";
import { ok } from "@connectai/result";
import {
  ConnectorRegistry,
  createConnectorRegistry,
  type Connector,
  type CapabilityDescriptor,
} from "../src/index.js";

function stubConnector(connectorId: string, provider: string): Connector {
  const capabilities: CapabilityDescriptor = {
    connectorId,
    provider,
    reads: [],
    actions: [],
    scopes: [],
  };
  return {
    capabilities: () => capabilities,
    read: async () => ok({ records: [] }),
    act: async () => ok({ status: "SUBMITTED" }),
    healthCheck: async () => ok({ state: "HEALTHY" }),
  };
}

describe("ConnectorRegistry", () => {
  it("registers and resolves a connector by id", () => {
    const registry = createConnectorRegistry();
    const gmail = stubConnector("gmail", "GMAIL");
    registry.register("gmail", gmail);

    expect(registry.get("gmail")).toBe(gmail);
    expect(registry.has("gmail")).toBe(true);
    expect(registry.get("missing")).toBeUndefined();
  });

  it("lists every registered connector", () => {
    const registry = new ConnectorRegistry();
    registry.register("gmail", stubConnector("gmail", "GMAIL"));
    registry.register(
      "google-calendar",
      stubConnector("google-calendar", "GOOGLE_CALENDAR"),
    );

    const ids = registry.list().map((entry) => entry.id);
    expect(ids).toContain("gmail");
    expect(ids).toContain("google-calendar");
    expect(registry.list()).toHaveLength(2);
  });

  it("replaces a re-registered id with the fresh instance", () => {
    const registry = new ConnectorRegistry();
    const first = stubConnector("gmail", "GMAIL");
    const second = stubConnector("gmail", "GMAIL");
    registry.register("gmail", first);
    registry.register("gmail", second);

    expect(registry.get("gmail")).toBe(second);
    expect(registry.list()).toHaveLength(1);
  });
});
