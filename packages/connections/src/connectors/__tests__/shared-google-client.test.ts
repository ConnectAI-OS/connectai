import { describe, it, expect } from "vitest";
import { OAUTH_CONFIG } from "../../oauth/platforms.js";

// if-3: buildServerConnectors resolves ONE account row and refreshes BOTH connectors from it, so the
// Calendar refresh routes through whatever provider that row carries (often GMAIL). That is only
// correct because the gmail and google-calendar platform configs share a single Google OAuth client.
// This pins that assumption: if a future change gives Calendar a distinct token URL or client, this
// test fails loudly, signaling that the dual-wire in server-connectors needs an explicit per-provider
// refresh before the configs are allowed to diverge.
describe("shared Google OAuth client (if-3 invariant)", () => {
  it("gmail and google-calendar share token URL + client id/secret env", () => {
    const gmail = OAUTH_CONFIG.gmail;
    const calendar = OAUTH_CONFIG["google-calendar"];

    expect(calendar.tokenUrl).toBe(gmail.tokenUrl);
    expect(calendar.clientIdEnv).toBe(gmail.clientIdEnv);
    expect(calendar.clientSecretEnv).toBe(gmail.clientSecretEnv);
    expect(calendar.tokenUrlEnv).toBe(gmail.tokenUrlEnv);

    // And concretely the shared Google client env names.
    expect(gmail.clientIdEnv).toBe("GOOGLE_OAUTH_CLIENT_ID");
    expect(gmail.clientSecretEnv).toBe("GOOGLE_OAUTH_CLIENT_SECRET");
  });
});
