import { describe, expect, it } from "vitest";
import { z } from "zod";
import { connectorKeyForDisconnectProvider } from "../../src/application/services/connections/disconnect.js";
import { disconnectSourceSchema, disconnectSourceToolBody } from "../../src/application/services/connections/disconnect-tool.js";
import { DisconnectParamsSchema } from "../../src/openapi/registry.js";

describe("disconnect_source tool metadata", () => {
  it("does not mislabel multi-provider disconnects as Google audit events", () => {
    expect(disconnectSourceToolBody.audit.externalSystem).toBeNull();
    expect(disconnectSourceToolBody.audit.verbInferrer({ provider: "GITHUB" })).toBe("DELETE");
    expect(disconnectSourceToolBody.audit.entityIdInferrer({ provider: "GITHUB" })).toBe("GITHUB");
  });

  it("persists only the selected provider in the disconnect input summary", () => {
    const redacted = disconnectSourceToolBody.persistence?.input?.({
      provider: "GITHUB",
      installationId: "12345",
      token: "secret-token",
    });

    expect(redacted).toEqual({ provider: "GITHUB" });
    expect(JSON.stringify(redacted)).not.toContain("12345");
    expect(JSON.stringify(redacted)).not.toContain("secret-token");
  });

  it("accepts every provider accepted by DELETE /connections/:provider", () => {
    const routeProviders = (DisconnectParamsSchema.shape.provider as z.ZodEnum<[string, ...string[]]>).options;
    const toolProviders = disconnectSourceSchema.provider.options;

    expect(toolProviders).toEqual(routeProviders);
  });

  it("can stop brain-side ingestion for every disconnect route provider", () => {
    const routeProviders = (DisconnectParamsSchema.shape.provider as z.ZodEnum<[string, ...string[]]>).options;

    for (const provider of routeProviders) {
      expect(connectorKeyForDisconnectProvider(provider), provider).toBeTruthy();
    }
  });
});
