// M4 detector unit tests. The two DETERMINISTIC detectors fire on the right derived-thread shapes
// and not on the wrong ones, and the dedupe key is STABLE across two runs for the same condition.
// No DB: a stubbed prisma returns canned EMAIL_THREAD Episodes; the detectors are pure of network.

import { describe, expect, it } from "vitest";
import { unansweredEmailDetector } from "../../src/application/insights/detectors/unanswered-email.js";
import { quietThreadDetector } from "../../src/application/insights/detectors/quiet-thread.js";
import { DEFAULT_INSIGHT_THRESHOLDS } from "../../src/application/insights/thresholds.js";
import type { DetectorContext } from "../../src/application/insights/detectors/types.js";

const NOW = new Date("2026-06-02T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface EpisodeRow {
  id: string;
  provider: string;
  externalId: string;
  occurredAt: Date;
  lastMessageDirection: "INBOUND" | "OUTBOUND" | null;
  messageCount: number | null;
  breadcrumb: { provider: string; externalId: string; permalink?: string };
}

function episode(over: Partial<EpisodeRow> & Pick<EpisodeRow, "id" | "externalId">): EpisodeRow {
  return {
    provider: "GMAIL",
    occurredAt: NOW,
    lastMessageDirection: "INBOUND",
    messageCount: 2,
    breadcrumb: { provider: "GMAIL", externalId: over.externalId },
    ...over,
  };
}

// A minimal prisma stub: episode.findMany returns the seeded rows (filtering on the where the
// detectors use); summary/brainFact findFirst return null (no refinement). Typed loosely as the
// PrismaClient surface the detectors touch.
function stubPrisma(rows: EpisodeRow[]) {
  return {
    episode: {
      findMany: async () =>
        rows.filter((r) => r.lastMessageDirection !== null),
    },
    summary: { findFirst: async () => null },
    brainFact: { findFirst: async () => null },
  } as unknown as DetectorContext["deps"]["prisma"];
}

function ctx(rows: EpisodeRow[]): DetectorContext {
  return {
    workspaceId: "ws-1",
    now: NOW,
    config: DEFAULT_INSIGHT_THRESHOLDS,
    deps: { prisma: stubPrisma(rows) },
  };
}

describe("unanswered-email detector", () => {
  it("fires on an inbound thread older than 24h", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", occurredAt: new Date(NOW.getTime() - 30 * HOUR) }),
    ];
    const findings = await unansweredEmailDetector.detect(ctx(rows));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.insightType).toBe("unanswered_email");
    expect(findings[0]!.confidence).toBeCloseTo(0.9);
    // Deterministic template: no name / subject, just the hours.
    expect(findings[0]!.observation).toMatch(/no reply for \d+h/);
  });

  it("does NOT fire on a fresh inbound thread (within the window)", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", occurredAt: new Date(NOW.getTime() - 2 * HOUR) }),
    ];
    expect(await unansweredEmailDetector.detect(ctx(rows))).toHaveLength(0);
  });

  it("does NOT fire when the owner replied last (OUTBOUND)", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "OUTBOUND", occurredAt: new Date(NOW.getTime() - 30 * HOUR) }),
    ];
    expect(await unansweredEmailDetector.detect(ctx(rows))).toHaveLength(0);
  });

  it("yields the SAME dedupeKey across two runs for the same condition", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", occurredAt: new Date(NOW.getTime() - 30 * HOUR) }),
    ];
    const a = await unansweredEmailDetector.detect(ctx(rows));
    const b = await unansweredEmailDetector.detect(ctx(rows));
    expect(a[0]!.dedupeKey).toBe(b[0]!.dedupeKey);
    expect(a[0]!.dedupeKey).toBe("unanswered_email:GMAIL:t1:2026-06-01");
  });

  it("changes the dedupeKey when a new message advances lastMessageAt into a new day bucket", async () => {
    const day1 = await unansweredEmailDetector.detect(
      ctx([episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", occurredAt: new Date("2026-05-30T09:00:00Z") })]),
    );
    const day2 = await unansweredEmailDetector.detect(
      ctx([episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", occurredAt: new Date("2026-05-31T09:00:00Z") })]),
    );
    expect(day1[0]!.dedupeKey).not.toBe(day2[0]!.dedupeKey);
  });
});

describe("quiet-thread detector", () => {
  it("fires on a previously-active thread (messageCount > 1) silent past 5 days", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "OUTBOUND", messageCount: 3, occurredAt: new Date(NOW.getTime() - 7 * DAY) }),
    ];
    const findings = await quietThreadDetector.detect(ctx(rows));
    expect(findings).toHaveLength(1);
    expect(findings[0]!.insightType).toBe("quiet_thread");
    expect(findings[0]!.confidence).toBeCloseTo(0.8);
    expect(findings[0]!.observation).toMatch(/quiet for \d+ days/);
  });

  it("does NOT fire on a single-message thread (never active)", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", messageCount: 1, occurredAt: new Date(NOW.getTime() - 7 * DAY) }),
    ];
    expect(await quietThreadDetector.detect(ctx(rows))).toHaveLength(0);
  });

  it("does NOT fire on a recently-active thread (within the window)", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", messageCount: 3, occurredAt: new Date(NOW.getTime() - 1 * DAY) }),
    ];
    expect(await quietThreadDetector.detect(ctx(rows))).toHaveLength(0);
  });

  it("suppresses a thread already firing unanswered-email this pass (de-overlap by externalId)", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", lastMessageDirection: "INBOUND", messageCount: 3, occurredAt: new Date(NOW.getTime() - 10 * DAY) }),
    ];
    const withoutSuppress = await quietThreadDetector.detect(ctx(rows));
    expect(withoutSuppress).toHaveLength(1);
    const suppressed = await quietThreadDetector.detect({ ...ctx(rows), suppressExternalIds: new Set(["t1"]) });
    expect(suppressed).toHaveLength(0);
  });

  it("yields a stable dedupeKey across two runs for the same condition", async () => {
    const rows = [
      episode({ id: "e1", externalId: "t1", messageCount: 3, occurredAt: new Date(NOW.getTime() - 7 * DAY) }),
    ];
    const a = await quietThreadDetector.detect(ctx(rows));
    const b = await quietThreadDetector.detect(ctx(rows));
    expect(a[0]!.dedupeKey).toBe(b[0]!.dedupeKey);
  });
});
