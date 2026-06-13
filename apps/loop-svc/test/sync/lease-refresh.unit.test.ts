// Unit: the CON-95 mid-run lease refresher loop (startLeaseRefresher), with fake timers + a stubbed
// $executeRaw, so the timer/cancellation/lost-lease behavior is provable without a DB or a real clock.
// The real CAS semantics (fenced extend keeps a concurrent claim BUSY; a crashed worker's lease still
// expires for re-claim) are proved against live SQL in orchestration.integration.test.ts.

// Bind a dummy DATABASE_URL before importing claim.js, which transitively imports the
// @connectai/database client singleton (env-resolved at import). This suite never touches the DB.
process.env["DATABASE_URL"] ??= "postgresql://stub:stub@127.0.0.1:5999/stub";
process.env["NODE_ENV"] = "test";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLeaseRefresher } from "../../src/sync/claim.js";

// A prisma stub whose $executeRaw records each call and returns a scripted affected-row count.
function stubPrisma(rows: number | ((callNo: number) => number)) {
  const calls: number[] = [];
  return {
    calls,
    prisma: {
      // Tagged-template signature, same shape claim.ts calls. We ignore the SQL and return a count.
      $executeRaw: (..._args: unknown[]): Promise<number> => {
        const n = calls.length + 1;
        calls.push(n);
        return Promise.resolve(typeof rows === "function" ? rows(n) : rows);
      },
    },
  };
}

const base = { workspaceId: "ws-1", connectionId: "conn-1", replicaId: "replica-1" } as const;

describe("startLeaseRefresher (CON-95 mid-run lease refresh)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("extends the lease periodically while the drain runs, and stop() cancels it", async () => {
    const { prisma, calls } = stubPrisma(1); // 1 row => still ours every tick
    const r = startLeaseRefresher({ prisma, ...base, intervalMs: 1000 });

    // A long drain: three intervals elapse, three extensions fire.
    await vi.advanceTimersByTimeAsync(3500);
    expect(calls.length).toBe(3);

    // stop() (the finally path) halts further refreshes: no more calls after cancellation.
    r.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.length).toBe(3);
  });

  it("stops and reports onLost when a refresh finds the claim is no longer ours (rows === 0)", async () => {
    let lost = 0;
    const { prisma, calls } = stubPrisma(0); // 0 rows => fenced out (another replica re-claimed)
    const r = startLeaseRefresher({ prisma, ...base, intervalMs: 1000, onLost: () => (lost += 1) });

    await vi.advanceTimersByTimeAsync(3500);
    expect(lost).toBe(1); // reported exactly once
    expect(calls.length).toBe(1); // and the refresher stopped itself after the lost tick
    r.stop();
  });

  it("keeps trying across transient errors (a DB blip must not kill the refresher)", async () => {
    let errs = 0;
    const prisma = { $executeRaw: (): Promise<number> => Promise.reject(new Error("blip")) };
    const r = startLeaseRefresher({ prisma, ...base, intervalMs: 1000, onError: () => (errs += 1) });

    await vi.advanceTimersByTimeAsync(2500);
    expect(errs).toBe(2); // both ticks errored, reported, and the loop survived (not stopped)
    r.stop();
  });

  it("defaults the interval to a third of the lease", async () => {
    const { prisma, calls } = stubPrisma(1);
    const r = startLeaseRefresher({ prisma, ...base, leaseMs: 9000 }); // -> 3000ms interval

    await vi.advanceTimersByTimeAsync(2999);
    expect(calls.length).toBe(0); // not yet
    await vi.advanceTimersByTimeAsync(2); // cross 3000
    expect(calls.length).toBe(1);
    r.stop();
  });
});
