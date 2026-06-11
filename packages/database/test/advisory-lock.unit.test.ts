// Unit: the session-level advisory-lock wrapper for the single-migration-runner (TASK-17).
// No DB: a fake client records the SQL it is asked to run so we can prove the acquire/run/release
// ordering, that the lock is released on BOTH success and error, and that the documented fixed lock
// key is used. The throwaway-container integration test (migrate-locked.integration.test.ts) proves
// the end-to-end serialization guarantee; this pins the wrapper logic cheaply.

import { describe, it, expect, vi } from "vitest";
import { MIGRATION_LOCK_KEY, withAdvisoryLock } from "../scripts/advisory-lock.mjs";

function fakeClient() {
  const calls: string[] = [];
  return {
    calls,
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      return { rows: [] };
    }),
  };
}

describe("MIGRATION_LOCK_KEY", () => {
  it("is a fixed bigint within int8 range (a stable, documented advisory key)", () => {
    expect(typeof MIGRATION_LOCK_KEY).toBe("bigint");
    // Signed 64-bit upper bound; the constant must fit pg's int8 advisory key.
    expect(MIGRATION_LOCK_KEY).toBeLessThan(2n ** 63n);
    expect(MIGRATION_LOCK_KEY).toBeGreaterThan(0n);
  });
});

describe("withAdvisoryLock", () => {
  it("acquires the lock, runs fn, then releases the lock (in order)", async () => {
    const client = fakeClient();
    const fn = vi.fn(async () => "result");

    const out = await withAdvisoryLock(client, fn);

    expect(out).toBe("result");
    expect(fn).toHaveBeenCalledTimes(1);
    // First call locks, last call unlocks, both on the SAME documented key.
    expect(client.calls[0]).toBe(`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`);
    expect(client.calls[client.calls.length - 1]).toBe(
      `SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`,
    );
  });

  it("releases the lock even when fn throws (finally), and re-throws the error", async () => {
    const client = fakeClient();
    const boom = new Error("migrate failed");
    const fn = vi.fn(async () => {
      throw boom;
    });

    await expect(withAdvisoryLock(client, fn)).rejects.toBe(boom);
    // The unlock still ran despite the throw.
    expect(client.calls.some((c) => c.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("does not let an unlock failure mask the fn result (session lock dies with the connection)", async () => {
    const calls: string[] = [];
    const client = {
      calls,
      query: vi.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes("pg_advisory_unlock")) throw new Error("connection dropped");
        return { rows: [] };
      }),
    };

    const out = await withAdvisoryLock(client, async () => "ok");
    expect(out).toBe("ok");
  });
});
