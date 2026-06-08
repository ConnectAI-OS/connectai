import { describe, expect, it } from "vitest";
import { disconnectSourceToolBody } from "../../src/application/services/connections/disconnect-tool.js";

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
});
