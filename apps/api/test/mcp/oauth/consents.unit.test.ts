// M5 consent management: listConsents (with client names) + revokeConsent
// (tombstone the consent + revoke the client's refresh tokens).

import { describe, expect, it, vi } from "vitest";
import { listConsents, revokeConsent } from "../../../src/routes/mcp/oauth/consents.js";
import type { PrismaClient } from "@connectai/database";

describe("listConsents", () => {
  it("returns the workspace's consents joined with the client display name", async () => {
    const consentFind = vi.fn().mockResolvedValue([
      { clientId: "mcp_a", scope: "mcp:bank.read", createdAt: new Date(1), revokedAt: null },
      { clientId: "mcp_b", scope: "mcp:bank.read", createdAt: new Date(2), revokedAt: new Date(3) },
    ]);
    const clientFind = vi.fn().mockResolvedValue([{ clientId: "mcp_a", clientName: "Claude Desktop" }]);
    const groupBy = vi.fn().mockResolvedValue([
      { clientId: "mcp_a", _count: { _all: 7 }, _max: { occurredAt: new Date(100) } },
    ]);
    const prisma = {
      mcpConsent: { findMany: consentFind },
      mcpOAuthClient: { findMany: clientFind },
      mcpAccessLog: { groupBy },
    } as unknown as PrismaClient;

    const agents = await listConsents(prisma, "ws_1");
    expect(consentFind.mock.calls[0]![0].where).toEqual({ workspaceId: "ws_1" });
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({ clientId: "mcp_a", clientName: "Claude Desktop", revokedAt: null, readCount: 7 });
    expect(agents[0]!.lastUsedAt).toEqual(new Date(100));
    // A client with no registration row + no usage falls back to null name / 0 reads.
    expect(agents[1]).toMatchObject({ clientId: "mcp_b", clientName: null, readCount: 0, lastUsedAt: null });
    expect(agents[1]!.revokedAt).not.toBeNull();
  });
});

describe("revokeConsent", () => {
  it("tombstones the consent AND revokes the client's refresh tokens (scoped)", async () => {
    const consentUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const refreshUpdate = vi.fn().mockResolvedValue({ count: 2 });
    const prisma = {
      mcpConsent: { updateMany: consentUpdate },
      mcpRefreshToken: { updateMany: refreshUpdate },
    } as unknown as PrismaClient;

    const count = await revokeConsent(prisma, "ws_1", "mcp_a", 1000);
    expect(count).toBe(1);
    // Workspace-scoped (no userId): the owner governs the workspace's agents.
    expect(consentUpdate.mock.calls[0]![0].where).toEqual({
      workspaceId: "ws_1", clientId: "mcp_a", revokedAt: null,
    });
    expect(refreshUpdate.mock.calls[0]![0].where).toEqual({
      workspaceId: "ws_1", clientId: "mcp_a", revokedAt: null,
    });
  });

  it("returns 0 when there was no active consent to revoke", async () => {
    const prisma = {
      mcpConsent: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      mcpRefreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as unknown as PrismaClient;
    expect(await revokeConsent(prisma, "ws", "c")).toBe(0);
  });
});
