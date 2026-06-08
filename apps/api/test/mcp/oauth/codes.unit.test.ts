// The auth-code + refresh-token store: find/consume single-use semantics and
// refresh rotation, with a fake prisma (no DB).

import { describe, expect, it, vi } from "vitest";
import {
  findAuthCode,
  markAuthCodeConsumed,
  createRefreshToken,
  rotateRefreshToken,
  isConsentActive,
  hashToken,
  REFRESH_TTL_SEC,
} from "../../../src/routes/mcp/oauth/codes.js";

const NOW = 1_000_000_000;
const future = new Date(NOW + 30_000);
const past = new Date(NOW - 30_000);

function prismaWith(parts: Record<string, unknown>): Parameters<typeof findAuthCode>[0] {
  return parts as unknown as Parameters<typeof findAuthCode>[0];
}

describe("findAuthCode", () => {
  const row = {
    clientId: "c", workspaceId: "ws", userId: "u", redirectUri: "https://a/cb",
    codeChallenge: "chal", scope: "mcp:bank.read", resource: "https://connai.dev/mcp",
    consumedAt: null, expiresAt: future,
  };

  it("returns the binding fields for a usable code", async () => {
    const prisma = prismaWith({ mcpAuthCode: { findUnique: vi.fn().mockResolvedValue(row) } });
    const found = await findAuthCode(prisma, "plain", NOW);
    expect(found).toEqual({
      clientId: "c", workspaceId: "ws", userId: "u", redirectUri: "https://a/cb",
      codeChallenge: "chal", scope: "mcp:bank.read", resource: "https://connai.dev/mcp",
    });
  });

  it("returns null for a missing, consumed, or expired code", async () => {
    expect(await findAuthCode(prismaWith({ mcpAuthCode: { findUnique: vi.fn().mockResolvedValue(null) } }), "x", NOW)).toBeNull();
    expect(await findAuthCode(prismaWith({ mcpAuthCode: { findUnique: vi.fn().mockResolvedValue({ ...row, consumedAt: new Date(NOW) }) } }), "x", NOW)).toBeNull();
    expect(await findAuthCode(prismaWith({ mcpAuthCode: { findUnique: vi.fn().mockResolvedValue({ ...row, expiresAt: past }) } }), "x", NOW)).toBeNull();
  });

  it("looks the code up by its HASH, not the plaintext", async () => {
    const findUnique = vi.fn().mockResolvedValue(row);
    await findAuthCode(prismaWith({ mcpAuthCode: { findUnique } }), "plaintext-code", NOW);
    expect(findUnique).toHaveBeenCalledWith({ where: { codeHash: hashToken("plaintext-code") } });
  });
});

describe("markAuthCodeConsumed (single-use)", () => {
  it("is true when this call won the race (count 1), false otherwise", async () => {
    expect(await markAuthCodeConsumed(prismaWith({ mcpAuthCode: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } }), "c", NOW)).toBe(true);
    expect(await markAuthCodeConsumed(prismaWith({ mcpAuthCode: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } }), "c", NOW)).toBe(false);
  });

  it("guards on consumedAt: null in the update where-clause", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    await markAuthCodeConsumed(prismaWith({ mcpAuthCode: { updateMany } }), "c", NOW);
    expect(updateMany.mock.calls[0]![0].where).toEqual({ codeHash: hashToken("c"), consumedAt: null });
  });
});

describe("createRefreshToken", () => {
  it("stores only the hash + expiry, returns the plaintext", async () => {
    const create = vi.fn().mockResolvedValue({});
    const token = await createRefreshToken(prismaWith({ mcpRefreshToken: { create } }), {
      clientId: "c", workspaceId: "ws", userId: "u", scope: "mcp:bank.read", nowMs: NOW,
    });
    const data = create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data["tokenHash"]).toBe(hashToken(token));
    expect(Object.values(data)).not.toContain(token);
    expect((data["expiresAt"] as Date).getTime()).toBe(NOW + REFRESH_TTL_SEC * 1000);
  });
});

describe("rotateRefreshToken", () => {
  const row = { id: "rt1", clientId: "c", workspaceId: "ws", userId: "u", scope: "mcp:bank.read", revokedAt: null, expiresAt: future };

  it("revokes the old token and issues a new one", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn().mockResolvedValue({});
    const prisma = prismaWith({
      mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue(row), updateMany, create },
    });
    const rotated = await rotateRefreshToken(prisma, "old", NOW);
    expect(rotated).not.toBeNull();
    expect(rotated!.newToken).toBeTruthy();
    expect(rotated!.workspaceId).toBe("ws");
    // The old token was revoked (atomic, guarded on revokedAt:null).
    expect(updateMany.mock.calls[0]![0].where).toEqual({ tokenHash: hashToken("old"), revokedAt: null });
    // The new token records its parent.
    expect(create.mock.calls[0]![0].data.rotatedFrom).toBe("rt1");
  });

  it("returns null for an unknown or expired token (revoked is the reuse-detection case below)", async () => {
    expect(await rotateRefreshToken(prismaWith({ mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue(null) } }), "x", NOW)).toBeNull();
    expect(await rotateRefreshToken(prismaWith({ mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue({ ...row, expiresAt: past }) } }), "x", NOW)).toBeNull();
  });

  it("returns null when it loses the revoke race (count 0) and does NOT mint", async () => {
    const create = vi.fn().mockResolvedValue({});
    const prisma = prismaWith({
      mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue(row), updateMany: vi.fn().mockResolvedValue({ count: 0 }), create },
    });
    expect(await rotateRefreshToken(prisma, "old", NOW)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("REUSE-DETECTION (M5): presenting an already-revoked token revokes the WHOLE family", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 3 });
    const create = vi.fn().mockResolvedValue({});
    const prisma = prismaWith({
      mcpRefreshToken: {
        findUnique: vi.fn().mockResolvedValue({ ...row, revokedAt: new Date(NOW - 1000) }),
        updateMany,
        create,
      },
    });
    expect(await rotateRefreshToken(prisma, "stolen", NOW)).toBeNull();
    // The family sweep is keyed by workspace+user+client, not the single token hash.
    expect(updateMany.mock.calls[0]![0].where).toEqual({
      workspaceId: "ws", userId: "u", clientId: "c", revokedAt: null,
    });
    // No new token is minted on a reuse.
    expect(create).not.toHaveBeenCalled();
  });

  it("does NOT family-sweep an unknown or expired token", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    expect(await rotateRefreshToken(prismaWith({ mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue(null), updateMany } }), "x", NOW)).toBeNull();
    expect(await rotateRefreshToken(prismaWith({ mcpRefreshToken: { findUnique: vi.fn().mockResolvedValue({ ...row, expiresAt: past }), updateMany } }), "x", NOW)).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("isConsentActive", () => {
  it("is true only for a present, non-revoked consent", async () => {
    const active = prismaWith({ mcpConsent: { findUnique: vi.fn().mockResolvedValue({ revokedAt: null }) } });
    expect(await isConsentActive(active, "ws", "u", "c")).toBe(true);

    const revoked = prismaWith({ mcpConsent: { findUnique: vi.fn().mockResolvedValue({ revokedAt: new Date(NOW) }) } });
    expect(await isConsentActive(revoked, "ws", "u", "c")).toBe(false);

    const missing = prismaWith({ mcpConsent: { findUnique: vi.fn().mockResolvedValue(null) } });
    expect(await isConsentActive(missing, "ws", "u", "c")).toBe(false);
  });

  it("looks up by the composite (workspaceId, userId, clientId) key", async () => {
    const findUnique = vi.fn().mockResolvedValue({ revokedAt: null });
    await isConsentActive(prismaWith({ mcpConsent: { findUnique } }), "ws", "u", "c");
    expect(findUnique.mock.calls[0]![0].where).toEqual({
      workspaceId_userId_clientId: { workspaceId: "ws", userId: "u", clientId: "c" },
    });
  });
});
