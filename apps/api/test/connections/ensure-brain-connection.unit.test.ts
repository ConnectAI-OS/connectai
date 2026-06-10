// Unit: ensureBrainConnection covers the OAuth connect brain-Connection flow, INCLUDING the sad path the
// whole catalog-seed fix exists to make diagnosable. HERMETIC: a fake PrismaClient + a spy logger; no DB.
//
// - catalog seeded + no existing brain Connection -> CREATE, return new id, enqueue path enabled.
// - catalog seeded + existing brain Connection    -> updateMany to READY, return existing id.
// - catalog ABSENT                                -> return null, NO connection write, error logged loudly.
// No em dashes (CLAUDE.md).
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { ensureBrainConnection } from "../../src/application/services/connections/ensure-brain-connection.js";

function makeLogger() {
  return { error: vi.fn() };
}

describe("ensureBrainConnection", () => {
  it("creates a brain Connection when the catalog row exists and none is present yet", async () => {
    const create = vi.fn(async () => ({ id: "conn_new" }));
    const updateMany = vi.fn();
    const logger = makeLogger();
    const prisma = {
      connectorType: { findUnique: async () => ({ id: "ct_gmail" }) },
      connection: {
        findFirst: async () => null, // no existing brain Connection
        create,
        updateMany,
      },
    } as unknown as PrismaClient;

    const id = await ensureBrainConnection(prisma, { workspaceId: "wsp_1", provider: "GMAIL", logger });

    expect(id).toBe("conn_new");
    expect(create).toHaveBeenCalledOnce();
    expect(updateMany).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("reactivates (updateMany READY) and returns the id when a brain Connection already exists", async () => {
    const create = vi.fn();
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const logger = makeLogger();
    const prisma = {
      connectorType: { findUnique: async () => ({ id: "ct_gmail" }) },
      connection: {
        findFirst: async () => ({ id: "conn_existing" }),
        create,
        updateMany,
      },
    } as unknown as PrismaClient;

    const id = await ensureBrainConnection(prisma, { workspaceId: "wsp_1", provider: "GMAIL", logger });

    expect(id).toBe("conn_existing");
    expect(updateMany).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("returns null and logs loudly (no connection write) when the ConnectorType catalog row is absent", async () => {
    // This is the exact dead-connection bug: OAuth side READY but no brain Connection -> never syncs.
    const create = vi.fn();
    const updateMany = vi.fn();
    const logger = makeLogger();
    const prisma = {
      connectorType: { findUnique: async () => null }, // catalog NOT seeded
      connection: { findFirst: async () => ({ id: "should-not-be-read" }), create, updateMany },
    } as unknown as PrismaClient;

    const id = await ensureBrainConnection(prisma, { workspaceId: "wsp_1", provider: "NOTION", logger });

    expect(id).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledOnce();
    // The log carries the connector key and workspace so the dead connection is diagnosable.
    const [obj, msg] = logger.error.mock.calls[0]!;
    expect(obj).toMatchObject({ provider: "NOTION", connectorKey: "notion", workspaceId: "wsp_1" });
    expect(msg).toMatch(/will NOT sync/i);
  });
});
