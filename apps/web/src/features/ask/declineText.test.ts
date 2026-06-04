import { describe, it, expect } from "vitest";
import { declineText, hasConnectedSources } from "@/features/ask/declineText";
import type { QueryAnswer } from "@/services/generated/api-types";

function answerWith(perSourceLen: number): QueryAnswer {
  return {
    answer: "",
    citations: [],
    freshness: {
      label: "as of last sync (pending)",
      pending: true,
      asOfClock: "2026-06-04T00:00:00.000Z",
      perSource: Array.from({ length: perSourceLen }, () => ({
        provider: "GMAIL",
        status: "READY",
        lastSyncedAt: null,
        actionRequired: false,
        stale: false,
      })),
    },
    coverage: { earliestCovered: null, backfilling: false },
    declined: true,
    reason: "no-grounding",
  };
}

describe("hasConnectedSources", () => {
  it("is true when at least one source is present", () => {
    expect(hasConnectedSources(answerWith(1))).toBe(true);
  });
  it("is false when no sources are present", () => {
    expect(hasConnectedSources(answerWith(0))).toBe(false);
  });
});

describe("declineText", () => {
  it("no-grounding WITH connected sources does NOT claim nothing is connected", () => {
    const text = declineText("no-grounding", true);
    expect(text).toMatch(/connected data/i);
    expect(text).not.toMatch(/nothing is connected/i);
  });
  it("no-grounding WITHOUT connected sources prompts to connect", () => {
    const text = declineText("no-grounding", false);
    expect(text).toMatch(/connect a source/i);
  });
  it("coverage-limit, stale, ambiguous are unchanged regardless of connection", () => {
    expect(declineText("coverage-limit", true)).toMatch(/outside the window/i);
    expect(declineText("stale", false)).toMatch(/reconnecting/i);
    expect(declineText("ambiguous", true)).toMatch(/narrow the question/i);
  });
});
