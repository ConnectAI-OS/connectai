import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  providerAccountFindFirst: vi.fn(),
  refreshHubSpotAccessToken: vi.fn(),
  readSecret: vi.fn(),
  writeSecret: vi.fn(),
}));

vi.mock("@connectai/database", () => ({
  prisma: {
    providerAccount: {
      findFirst: mocks.providerAccountFindFirst,
    },
  },
}));

vi.mock("@connectai/vault", () => ({
  readSecret: mocks.readSecret,
  writeSecret: mocks.writeSecret,
}));

vi.mock("../../oauth/refresh.js", () => ({
  refreshHubSpotAccessToken: mocks.refreshHubSpotAccessToken,
}));

describe("buildHubSpotConnector", () => {
  const requiredScopes = ["oauth", "crm.objects.deals.read"];

  beforeEach(() => {
    mocks.providerAccountFindFirst.mockReset();
    mocks.refreshHubSpotAccessToken.mockReset();
    mocks.readSecret.mockReset();
    mocks.writeSecret.mockReset();
  });

  it("does not echo malformed vault secret contents in credential parse errors", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa1",
      status: "READY",
      credentialId: "cred1",
      connection: { credentialId: "cred1" },
    });
    mocks.readSecret.mockResolvedValue('{"refreshToken":"hs-secret-prefix"');

    const { buildHubSpotConnector } = await import("../hubspot/server.js");
    const result = await buildHubSpotConnector({ workspaceId: "w1", providerAccountId: "pa1" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PROVIDER_CREDENTIAL_UNREADABLE");
    expect(result.error.message).toBe("Could not read HubSpot credential.");
    expect(result.error.message).not.toContain("hs-secret-prefix");
  });

  it("fails closed when stored HubSpot granted scopes are missing", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa1",
      status: "READY",
      credentialId: "cred1",
      connection: { credentialId: "cred1" },
    });
    mocks.readSecret.mockResolvedValue(JSON.stringify({ provider: "hubspot", refreshToken: "hs-refresh" }));

    const { buildHubSpotConnector } = await import("../hubspot/server.js");
    const result = await buildHubSpotConnector({ workspaceId: "w1", providerAccountId: "pa1" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("HUBSPOT_SCOPE_MISSING");
    expect(mocks.refreshHubSpotAccessToken).not.toHaveBeenCalled();
  });

  it("fails closed when stored HubSpot granted scopes omit CRM read", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa1",
      status: "READY",
      credentialId: "cred1",
      connection: { credentialId: "cred1" },
    });
    mocks.readSecret.mockResolvedValue(
      JSON.stringify({
        provider: "hubspot",
        refreshToken: "hs-refresh",
        scopes: ["oauth"],
      }),
    );

    const { buildHubSpotConnector } = await import("../hubspot/server.js");
    const result = await buildHubSpotConnector({ workspaceId: "w1", providerAccountId: "pa1" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("HUBSPOT_SCOPE_MISSING");
    expect(result.error.message).toContain("crm.objects.deals.read");
    expect(mocks.refreshHubSpotAccessToken).not.toHaveBeenCalled();
  });

  it("persists a refresh token rotated during health checks", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa1",
      status: "READY",
      credentialId: "cred1",
      connection: { credentialId: "cred1" },
    });
    mocks.readSecret.mockResolvedValue(
      JSON.stringify({
        provider: "hubspot",
        refreshToken: "hs-refresh-1",
        scopes: requiredScopes,
      }),
    );
    mocks.refreshHubSpotAccessToken
      .mockResolvedValueOnce({
        ok: true,
        data: {
          accessToken: "hs-access-1",
          expiresAt: "2026-06-03T18:00:00.000Z",
          hubId: "123456",
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          accessToken: "hs-access-2",
          refreshToken: "hs-refresh-2",
          expiresAt: "2026-06-03T18:30:00.000Z",
          hubId: "123456",
        },
      });

    const { buildHubSpotConnector } = await import("../hubspot/server.js");
    const result = await buildHubSpotConnector({ workspaceId: "w1", providerAccountId: "pa1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const health = await result.data.hubspot.healthCheck();
    expect(health.ok).toBe(true);
    if (!health.ok) return;
    expect(health.data.state).toBe("HEALTHY");

    expect(mocks.writeSecret).toHaveBeenCalledTimes(1);
    const [key, raw] = mocks.writeSecret.mock.calls[0] as [string, string];
    expect(key).toBe("cred_cred1");
    expect(JSON.parse(raw)).toMatchObject({
      provider: "hubspot",
      refreshToken: "hs-refresh-2",
      hubId: "123456",
      scopes: requiredScopes,
    });
  });
});
