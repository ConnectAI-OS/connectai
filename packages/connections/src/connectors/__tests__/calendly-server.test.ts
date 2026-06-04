import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCalendlyConnector } from "../calendly/server.js";

const mocks = vi.hoisted(() => ({
  providerAccountFindFirst: vi.fn(),
  readSecret: vi.fn(),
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
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("buildCalendlyConnector", () => {
  beforeEach(() => {
    mocks.providerAccountFindFirst.mockReset();
    mocks.readSecret.mockReset();
  });

  it("reads the vault credential, wires live transport, and registers calendly", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa-1",
      status: "READY",
      credentialId: "cred-row",
      connection: { credentialId: null },
    });
    mocks.readSecret.mockResolvedValue(JSON.stringify({
      provider: "calendly",
      accessToken: "cal-access",
      refreshToken: "cal-refresh",
      userUri: "https://api.calendly.com/users/user-1",
      organizationUri: "https://api.calendly.com/organizations/org-1",
      scopes: ["scheduled_events:read", "users:read"],
    }));

    const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const parsed = new URL(String(url));
      expect((init?.headers as Record<string, string> | undefined)?.authorization).toBe("Bearer cal-access");
      if (parsed.pathname === "/users/me") {
        return jsonResponse({
          resource: {
            uri: "https://api.calendly.com/users/user-1",
            current_organization: "https://api.calendly.com/organizations/org-1",
          },
        });
      }
      throw new Error(`unexpected request ${parsed.toString()}`);
    }) as unknown as typeof fetch;

    const built = await buildCalendlyConnector({
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
      fetcher,
    });

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(mocks.readSecret).toHaveBeenCalledWith("cred_cred-row");
    expect(built.data.registry.get("calendly")).toBe(built.data.calendly);
    expect(built.data.calendly.capabilities().scopes).toEqual([
      "scheduled_events:read",
      "users:read",
    ]);

    const health = await built.data.calendly.healthCheck();
    expect(health.ok).toBe(true);
    if (health.ok) expect(health.data.state).toBe("HEALTHY");
  });

  it("fails closed when the Calendly ProviderAccount is not READY", async () => {
    mocks.providerAccountFindFirst.mockResolvedValue({
      id: "pa-1",
      status: "ACTION_REQUIRED",
      credentialId: "cred-row",
      connection: { credentialId: null },
    });

    const built = await buildCalendlyConnector({
      workspaceId: "ws-1",
      providerAccountId: "pa-1",
    });

    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error.code).toBe("PROVIDER_ACCOUNT_NOT_READY");
    expect(mocks.readSecret).not.toHaveBeenCalled();
  });
});
