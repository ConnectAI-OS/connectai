// Fix 2 (honest freshness): the freshness verdict must tell the truth about RETRIEVABILITY, not just
// "did a sync run". The prod incident: the inference gateway ran out of credits, so a connection synced
// (lastSyncAt stamped, episodes written) but every embed failed (0 chunks). The connect UI showed
// "synced / Data through <today>" while the brain held nothing searchable. A READY+synced connection
// whose episodes are all chunkless must read as 'degraded', not 'fresh'.

import { describe, expect, it } from "vitest";
import {
  freshnessVerdict,
  RETRIEVABLE_FRACTION_FLOOR,
} from "../../src/application/services/connections/freshness-verdict.js";

const READY = (episodeCount: number, retrievableEpisodeCount: number) => ({
  status: "READY",
  lastSyncedAt: new Date(),
  episodeCount,
  retrievableEpisodeCount,
});

describe("freshnessVerdict", () => {
  it("READY + synced + ALL episodes retrievable -> fresh", () => {
    expect(freshnessVerdict(READY(110, 110))).toBe("fresh");
  });

  it("READY + synced + a comfortable majority retrievable -> fresh (a small indexing tail does not nag)", () => {
    // AsterOps after the cursor-reset recovery: 91 of 110 searchable (~83%) is healthy.
    expect(freshnessVerdict(READY(110, 91))).toBe("fresh");
  });

  it("READY + synced but MOST episodes are not searchable (the partial-failure incident) -> degraded", () => {
    // The real incident: AsterOps had 4 of 110 episodes chunked (~3.6%) because embeds failed. A
    // boolean 'has at least one chunk' check would have wrongly read this as 'fresh'.
    expect(freshnessVerdict(READY(110, 4))).toBe("degraded");
    // Stommasi19 mid-backfill: 56 of 318 (~18%) is honestly still "indexing".
    expect(freshnessVerdict(READY(318, 56))).toBe("degraded");
  });

  it("READY + synced + ZERO retrievable (total embed blackout) -> degraded", () => {
    expect(freshnessVerdict(READY(50, 0))).toBe("degraded");
  });

  it("the floor is a >= boundary: exactly at the floor is fresh, just under is degraded", () => {
    const n = 100;
    const atFloor = Math.ceil(n * RETRIEVABLE_FRACTION_FLOOR);
    expect(freshnessVerdict(READY(n, atFloor))).toBe("fresh");
    expect(freshnessVerdict(READY(n, atFloor - 1))).toBe("degraded");
  });

  it("READY + synced + NO episodes yet (legitimately empty source) -> fresh, NOT degraded", () => {
    // An empty mailbox / brand-new connection has nothing to embed; that is not a degraded state.
    expect(freshnessVerdict(READY(0, 0))).toBe("fresh");
  });

  it("READY but never synced -> pending (regardless of retrievability)", () => {
    expect(
      freshnessVerdict({ status: "READY", lastSyncedAt: null, episodeCount: 0, retrievableEpisodeCount: 0 }),
    ).toBe("pending");
  });

  it("ACTION_REQUIRED -> stale, even with a recent sync (never render a dead source as current)", () => {
    expect(
      freshnessVerdict({ status: "ACTION_REQUIRED", lastSyncedAt: new Date(), episodeCount: 110, retrievableEpisodeCount: 110 }),
    ).toBe("stale");
  });

  it("a non-READY, non-ACTION_REQUIRED status -> pending", () => {
    expect(
      freshnessVerdict({ status: "CONNECTING", lastSyncedAt: null, episodeCount: 0, retrievableEpisodeCount: 0 }),
    ).toBe("pending");
  });
});
