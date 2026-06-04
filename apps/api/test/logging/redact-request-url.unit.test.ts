import { describe, expect, it } from "vitest";
import { redactRequestUrlForLogging } from "../../src/logging/redact-request-url.js";

describe("redactRequestUrlForLogging", () => {
  it("redacts OAuth callback code and state query values", () => {
    expect(
      redactRequestUrlForLogging(
        "/oauth/hubspot/callback?code=auth-code-123&state=signed-state-456&other=kept",
      ),
    ).toBe("/oauth/hubspot/callback?code=%5BREDACTED%5D&state=%5BREDACTED%5D&other=kept");
  });

  it("leaves non-callback URLs unchanged", () => {
    expect(redactRequestUrlForLogging("/oauth/hubspot/authorize?returnTo=/connections")).toBe(
      "/oauth/hubspot/authorize?returnTo=/connections",
    );
  });
});
