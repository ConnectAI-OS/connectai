import { describe, it, expect } from "vitest";
import { declineText, declineAction, hasConnectedSources } from "@/lib/declineText";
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
  it("capability-gap prompts to connect the missing source, NOT the generic no-grounding copy", () => {
    // A question naming an unconnected provider ("...in Slack?") must read as an honest
    // capability gap, never the scary "I could not find an answer in your connected data".
    const text = declineText("capability-gap", true);
    expect(text).toMatch(/connect/i);
    expect(text).not.toMatch(/connected data/i);
    expect(text).not.toMatch(/could not find an answer/i);
  });
  it("coverage-limit, stale, ambiguous are unchanged regardless of connection", () => {
    expect(declineText("coverage-limit", true)).toMatch(/outside the window/i);
    expect(declineText("stale", false)).toMatch(/reconnecting/i);
    expect(declineText("ambiguous", true)).toMatch(/narrow the question/i);
  });
  it("service-unavailable reads as a temporary outage, NEVER the no-data / connect copy", () => {
    // Fix 3: an inference outage (the gateway-credits incident) must not be reported as "I could not
    // find an answer in your connected data" (no data) or "connect a source" (setup). It is temporary.
    const text = declineText("service-unavailable", true);
    expect(text).toMatch(/try again/i);
    expect(text).not.toMatch(/could not find an answer/i);
    expect(text).not.toMatch(/connected data/i);
    expect(text).not.toMatch(/connect a source/i);
  });
});

describe("declineAction (single source of truth for the decline CTA on BOTH renderers)", () => {
  it("capability-gap offers a Connect action to /connections", () => {
    expect(declineAction("capability-gap")).toEqual({ label: "Connect a source", to: "/connections" });
  });
  it("stale offers a Reconnect action to /connections", () => {
    expect(declineAction("stale")).toEqual({ label: "Reconnect", to: "/connections" });
  });
  it("no-grounding, coverage-limit, ambiguous have no action (null)", () => {
    expect(declineAction("no-grounding")).toBeNull();
    expect(declineAction("coverage-limit")).toBeNull();
    expect(declineAction("ambiguous")).toBeNull();
  });
});

describe("declineText fallback (kept)", () => {
  it("falls back to the no-grounding copy for an unknown reason (future union widening)", () => {
    // The generated reason union could widen; the default branch must not render
    // blank. Pass an out-of-union value to document the runtime fallback.
    // @ts-expect-error intentionally out-of-union to exercise the default branch
    expect(declineText("totally-new-reason", true)).toMatch(/connected data/i);
    // @ts-expect-error intentionally out-of-union to exercise the default branch
    expect(declineText("totally-new-reason", false)).toMatch(/connect a source/i);
  });
});
