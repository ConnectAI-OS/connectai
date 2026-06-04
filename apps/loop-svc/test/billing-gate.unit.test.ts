// Unit: the loop billing gate. Hermetic (fake prisma); no DB. Proves an entitled
// workspace is allowed with no log, and an unentitled one is skipped WITH a SKIP
// log line. The per-status truth table is covered in @connectai/database's
// entitlement test; here we assert the loop's allow/skip + logging contract that
// both ingest (sync.connection, backfill) and synthesis (insight.pass) rely on.

import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@connectai/database";
import { loopEntitled } from "../src/billing-gate.js";

// This suite asserts the loop SKIPS unentitled workspaces, which only happens
// when billing is ON. With the kill-switch off (default), the loop runs for all.
process.env["BILLING_ENABLED"] = "true";

function prismaWith(status: string | null): PrismaClient {
  return {
    subscription: {
      findUnique: async () => (status === null ? null : { status }),
    },
  } as unknown as PrismaClient;
}

describe("loopEntitled", () => {
  it("allows an entitled (trialing) workspace and logs nothing", async () => {
    const log = vi.fn();
    const allowed = await loopEntitled(prismaWith("trialing"), "wsp-1", "sync.connection c1", log);
    expect(allowed).toBe(true);
    expect(log).not.toHaveBeenCalled();
  });

  it("allows an active workspace", async () => {
    const log = vi.fn();
    expect(await loopEntitled(prismaWith("active"), "wsp-1", "insight.pass", log)).toBe(true);
    expect(log).not.toHaveBeenCalled();
  });

  it("skips an unentitled (past_due) workspace and logs a SKIP line", async () => {
    const log = vi.fn();
    const allowed = await loopEntitled(prismaWith("past_due"), "wsp-1", "sync.connection c1", log);
    expect(allowed).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain("SKIP");
    expect(log.mock.calls[0][0]).toContain("wsp-1");
  });

  it("skips a brand-new (no subscription) workspace", async () => {
    const log = vi.fn();
    expect(await loopEntitled(prismaWith(null), "wsp-1", "backfill c1", log)).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
