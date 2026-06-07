// M6 Personal Access Tokens: mint (hashed, plaintext once), resolve, list, revoke.

import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  generatePat,
  looksLikePat,
  mintPat,
  resolvePatPrincipal,
  listPats,
  revokePat,
  MAX_ACTIVE_PATS,
  PatLimitError,
} from "../../../src/routes/mcp/oauth/pat.js";
import type { PrismaClient } from "@connectai/database";

const hash = (t: string): string => createHash("sha256").update(t).digest("hex");

describe("generatePat / looksLikePat", () => {
  it("mints a prefixed high-entropy token recognizable by its prefix", () => {
    const t = generatePat();
    expect(t.startsWith("cmcp_")).toBe(true);
    expect(t.length).toBeGreaterThan(20);
    expect(looksLikePat(t)).toBe(true);
    expect(looksLikePat("eyJ.jwt.token")).toBe(false);
  });
});

describe("mintPat", () => {
  it("stores only the HASH, no expiry by default, returns the plaintext once", async () => {
    const create = vi.fn().mockResolvedValue({ id: "pat_1" });
    const count = vi.fn().mockResolvedValue(0);
    const prisma = { mcpAccessToken: { create, count } } as unknown as PrismaClient;
    const { id, token } = await mintPat(prisma, { workspaceId: "ws", userId: "u", label: "cli" });
    expect(id).toBe("pat_1");
    expect(token.startsWith("cmcp_")).toBe(true);
    const data = create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data["tokenHash"]).toBe(hash(token));
    expect(Object.values(data)).not.toContain(token); // plaintext never stored
    expect(data["label"]).toBe("cli");
    expect(data["expiresAt"]).toBeNull(); // no ttlDays => never expires
    // The cap counts only this (workspace, user)'s active tokens: not revoked AND
    // not expired (expired tokens free a slot).
    const where = count.mock.calls[0]![0].where as Record<string, unknown>;
    expect(where["workspaceId"]).toBe("ws");
    expect(where["userId"]).toBe("u");
    expect(where["revokedAt"]).toBeNull();
    expect(where["OR"]).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
  });

  it("sets expiresAt ~ now + ttlDays when a finite lifetime is given", async () => {
    const create = vi.fn().mockResolvedValue({ id: "pat_2" });
    const count = vi.fn().mockResolvedValue(0);
    const prisma = { mcpAccessToken: { create, count } } as unknown as PrismaClient;
    const before = Date.now();
    await mintPat(prisma, { workspaceId: "ws", userId: "u", label: "cli", ttlDays: 30 });
    const data = create.mock.calls[0]![0].data as { expiresAt: Date };
    const expectedMs = before + 30 * 86_400_000;
    expect(data.expiresAt).toBeInstanceOf(Date);
    expect(Math.abs(data.expiresAt.getTime() - expectedMs)).toBeLessThan(5_000);
  });

  it("throws PatLimitError (without creating) once the active-PAT cap is reached", async () => {
    const create = vi.fn();
    const count = vi.fn().mockResolvedValue(MAX_ACTIVE_PATS);
    const prisma = { mcpAccessToken: { create, count } } as unknown as PrismaClient;
    await expect(mintPat(prisma, { workspaceId: "ws", userId: "u", label: "cli" })).rejects.toBeInstanceOf(PatLimitError);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("resolvePatPrincipal", () => {
  it("resolves a valid PAT to a workspace-scoped principal + stamps lastUsedAt", async () => {
    const update = vi.fn().mockResolvedValue({});
    const prisma = {
      mcpAccessToken: {
        findUnique: vi.fn().mockResolvedValue({ id: "pat_1", userId: "u", workspaceId: "ws", revokedAt: null }),
        update,
      },
    } as unknown as PrismaClient;
    const p = await resolvePatPrincipal(prisma, "cmcp_abc");
    expect(p).toEqual({ userId: "u", workspaceId: "ws", clientId: "pat:pat_1" });
    expect(update).toHaveBeenCalledTimes(1); // lastUsedAt stamped
  });

  it("returns null for a non-PAT bearer (no hash lookup)", async () => {
    const findUnique = vi.fn();
    const prisma = { mcpAccessToken: { findUnique } } as unknown as PrismaClient;
    expect(await resolvePatPrincipal(prisma, "not-a-pat")).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("returns null for an unknown or revoked PAT", async () => {
    const unknown = { mcpAccessToken: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as PrismaClient;
    expect(await resolvePatPrincipal(unknown, "cmcp_x")).toBeNull();
    const revoked = {
      mcpAccessToken: { findUnique: vi.fn().mockResolvedValue({ id: "p", userId: "u", workspaceId: "ws", revokedAt: new Date() }) },
    } as unknown as PrismaClient;
    expect(await resolvePatPrincipal(revoked, "cmcp_x")).toBeNull();
  });

  it("denies an EXPIRED PAT exactly like a revoked one (and does not stamp lastUsedAt)", async () => {
    const update = vi.fn();
    const expired = {
      mcpAccessToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: "p",
          userId: "u",
          workspaceId: "ws",
          revokedAt: null,
          expiresAt: new Date(Date.now() - 1000), // 1s in the past
        }),
        update,
      },
    } as unknown as PrismaClient;
    expect(await resolvePatPrincipal(expired, "cmcp_x")).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it("resolves a not-yet-expired PAT", async () => {
    const future = {
      mcpAccessToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: "p",
          userId: "u",
          workspaceId: "ws",
          revokedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaClient;
    expect(await resolvePatPrincipal(future, "cmcp_x")).toEqual({ userId: "u", workspaceId: "ws", clientId: "pat:p" });
  });
});

describe("listPats / revokePat", () => {
  it("lists without the hash, enriches readCount from the audit log, and revokes scoped to (workspace, user)", async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        { id: "p1", label: "cli", lastUsedAt: null, createdAt: new Date(), revokedAt: null, expiresAt: null },
      ]);
    // The PAT logs under clientId `pat:<id>`; readCount + a backstop lastUsedAt come from it.
    const groupBy = vi.fn().mockResolvedValue([{ clientId: "pat:p1", _count: { _all: 4 }, _max: { occurredAt: new Date(500) } }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = { mcpAccessToken: { findMany, updateMany }, mcpAccessLog: { groupBy } } as unknown as PrismaClient;

    const list = await listPats(prisma, "ws", "u");
    expect(findMany.mock.calls[0]![0].select).not.toHaveProperty("tokenHash");
    expect(list[0]!.label).toBe("cli");
    expect(list[0]!.expiresAt).toBeNull();
    expect(findMany.mock.calls[0]![0].select).toHaveProperty("expiresAt", true);
    expect(list[0]!.readCount).toBe(4);
    // lastUsedAt was unset on the row; the audit max backstops it.
    expect(list[0]!.lastUsedAt).toEqual(new Date(500));
    // The groupBy is scoped to the workspace + the PAT's pat:<id> clientIds.
    expect(groupBy.mock.calls[0]![0].where).toEqual({ workspaceId: "ws", clientId: { in: ["pat:p1"] } });

    expect(await revokePat(prisma, "ws", "u", "p1")).toBe(true);
    // Personal token: revoke is scoped to (id, workspace, user), not just workspace.
    expect(updateMany.mock.calls[0]![0].where).toEqual({ id: "p1", workspaceId: "ws", userId: "u", revokedAt: null });
  });

  it("keeps an expired (not revoked) token listable and revocable for cleanup", async () => {
    const past = new Date(Date.now() - 1000);
    const findMany = vi
      .fn()
      .mockResolvedValue([{ id: "p1", label: "old", lastUsedAt: null, createdAt: new Date(), revokedAt: null, expiresAt: past }]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      mcpAccessToken: { findMany, updateMany },
      mcpAccessLog: { groupBy: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;

    // listPats does NOT filter on expiry, so the owner can see + clean up expired tokens.
    const list = await listPats(prisma, "ws", "u");
    expect(list[0]!.expiresAt).toEqual(past);
    // revokePat matches revokedAt:null regardless of expiry, so revoke still works.
    expect(await revokePat(prisma, "ws", "u", "p1")).toBe(true);
  });

  it("does not query the audit log when the user has no tokens", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const groupBy = vi.fn();
    const prisma = { mcpAccessToken: { findMany }, mcpAccessLog: { groupBy } } as unknown as PrismaClient;
    expect(await listPats(prisma, "ws", "u")).toEqual([]);
    expect(groupBy).not.toHaveBeenCalled();
  });
});
