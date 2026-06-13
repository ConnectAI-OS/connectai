// SelfHostLicense repo integration test (CON-34 PR2). Against a throwaway
// pgvector + the applied additive migration, it proves the three invariants the
// design leans on:
//   1. import persists the projected columns + the whole claim set,
//   2. "at most one active row": a second import REPLACES the first,
//   3. the clock high-water-mark is monotonic and carries FORWARD across imports
//      (a fresh import never lowers it), and advanceClockHighWaterMark only ever
//      advances (the clock-rollback mitigation, design §4).
//
// No em dashes (CLAUDE.md).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startThrowawayPg, stopThrowawayPg, type PgHarness } from "./helpers/pg.js";
import {
  createPrismaClient,
  importSelfHostLicense,
  getActiveSelfHostLicense,
  advanceClockHighWaterMark,
  type PrismaClient,
} from "../src/index.js";

let harness: PgHarness | undefined;
let prisma: PrismaClient;

beforeAll(async () => {
  harness = await startThrowawayPg();
  prisma = createPrismaClient(harness.databaseUrl);
});

afterAll(async () => {
  await prisma?.$disconnect();
  stopThrowawayPg(harness);
});

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;

function input(over: Partial<Parameters<typeof importSelfHostLicense>[1]> = {}) {
  const issued = new Date(T0);
  const expires = new Date(T0 + 365 * DAY);
  return {
    rawToken: "v4.public.fake-token",
    licenseId: "11111111-1111-1111-1111-111111111111",
    tier: "connected_selfhost",
    issuedAt: issued,
    notBefore: null,
    expiresAt: expires,
    graceDays: 30,
    claims: { lic: "11111111-1111-1111-1111-111111111111", tier: "connected_selfhost" },
    nowMs: T0,
    ...over,
  };
}

describe("SelfHostLicense repo", () => {
  it("imports a license, projecting columns + storing the whole claim set", async () => {
    const row = await importSelfHostLicense(prisma, input());
    expect(row.licenseId).toBe("11111111-1111-1111-1111-111111111111");
    expect(row.tier).toBe("connected_selfhost");
    expect(row.graceDays).toBe(30);
    expect(row.expiresAt.getTime()).toBe(T0 + 365 * DAY);
    expect(row.clockHighWaterMark.getTime()).toBe(T0);
    expect((row.claims as { tier: string }).tier).toBe("connected_selfhost");

    const active = await getActiveSelfHostLicense(prisma);
    expect(active?.id).toBe(row.id);
  });

  it("keeps at most one active row: a second import replaces the first", async () => {
    const first = await importSelfHostLicense(
      prisma,
      input({ licenseId: "aaaaaaaa-0000-0000-0000-000000000001", rawToken: "v4.public.first" }),
    );
    const second = await importSelfHostLicense(
      prisma,
      input({
        licenseId: "bbbbbbbb-0000-0000-0000-000000000002",
        rawToken: "v4.public.second",
        nowMs: T0 + 10 * DAY,
      }),
    );

    const count = await prisma.selfHostLicense.count();
    expect(count).toBe(1);
    const active = await getActiveSelfHostLicense(prisma);
    expect(active?.id).toBe(second.id);
    expect(active?.id).not.toBe(first.id);
    expect(active?.licenseId).toBe("bbbbbbbb-0000-0000-0000-000000000002");
  });

  it("carries the high-water-mark FORWARD across imports (never lowers it)", async () => {
    // Import once at a LATER wall clock, establishing a high mark.
    await importSelfHostLicense(prisma, input({ nowMs: T0 + 100 * DAY }));
    let active = await getActiveSelfHostLicense(prisma);
    expect(active?.clockHighWaterMark.getTime()).toBe(T0 + 100 * DAY);

    // Re-import with an EARLIER wall clock (simulating a rolled-back clock). The
    // mark must NOT regress.
    await importSelfHostLicense(prisma, input({ nowMs: T0 + 5 * DAY }));
    active = await getActiveSelfHostLicense(prisma);
    expect(active?.clockHighWaterMark.getTime()).toBe(T0 + 100 * DAY);
  });

  it("advances the high-water-mark monotonically and never regresses", async () => {
    // Fresh slate (a clean box): the prior tests' imports carried a high mark
    // FORWARD (the monotonic guarantee), so clear it to assert absolute values.
    await prisma.selfHostLicense.deleteMany({});
    const row = await importSelfHostLicense(prisma, input({ nowMs: T0 }));

    // A later observation advances the mark.
    const advanced = await advanceClockHighWaterMark(prisma, row.id, T0 + 50 * DAY);
    expect(advanced.getTime()).toBe(T0 + 50 * DAY);

    // An earlier observation (rolled-back clock) is a no-op: the mark holds.
    const held = await advanceClockHighWaterMark(prisma, row.id, T0 + 1 * DAY);
    expect(held.getTime()).toBe(T0 + 50 * DAY);

    const active = await getActiveSelfHostLicense(prisma);
    expect(active?.clockHighWaterMark.getTime()).toBe(T0 + 50 * DAY);
  });
});
