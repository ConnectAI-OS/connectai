// Unit: deterministic named-provider capability-gap detection.
//
// A question that explicitly names an unconnected provider ("...in Slack?") must be detected as a
// capability gap WITHOUT depending on the LLM classifier, so it returns the honest "Slack isn't
// connected" texture instead of routing to semantic_search, finding nothing, and degrading to the
// generic no-grounding decline. Conservative: only distinctive brand tokens, and only when NONE of
// that provider's kinds are available from any connected source.
import { describe, it, expect } from "vitest";
import { EpisodeKind } from "@connectai/database";
import { namedProviderGapKind, type ConnectionContext } from "../../src/application/services/query/connection-context.js";

function ctx(...kinds: EpisodeKind[]): ConnectionContext {
  return { connected: [], availableKinds: new Set(kinds) };
}

describe("namedProviderGapKind", () => {
  it("gaps when the question names a provider whose kind is not connected", () => {
    // No CHAT_THREAD source connected (Slack/Discord/MS365 all absent).
    expect(namedProviderGapKind("What recent decisions came up in Slack?", ctx(EpisodeKind.EMAIL_THREAD)))
      .toBe(EpisodeKind.CHAT_THREAD);
    expect(namedProviderGapKind("Summarize the latest Notion notes about strategy", ctx(EpisodeKind.EMAIL_THREAD)))
      .toBe(EpisodeKind.DOCUMENT);
  });

  it("does NOT gap when the named provider's kind IS available", () => {
    // Slack connected => CHAT_THREAD available.
    expect(namedProviderGapKind("What came up in Slack?", ctx(EpisodeKind.CHAT_THREAD))).toBeNull();
  });

  it("does NOT gap when the kind is available via a DIFFERENT provider (conservative)", () => {
    // "Linear" maps to ISSUE_TRACKER_ITEM; GitHub (also ISSUE_TRACKER_ITEM) is connected.
    expect(namedProviderGapKind("any open Linear issues?", ctx(EpisodeKind.ISSUE_TRACKER_ITEM))).toBeNull();
  });

  it("does NOT gap on a generic question that names no provider", () => {
    expect(namedProviderGapKind("what changed this week?", ctx())).toBeNull();
    expect(namedProviderGapKind("what meetings are coming up?", ctx())).toBeNull();
  });

  it("matches only at word boundaries (no false positive inside another word)", () => {
    // "slacker" must not trigger the Slack pattern.
    expect(namedProviderGapKind("who is the biggest slacker on the team?", ctx())).toBeNull();
  });

  it("is case-insensitive", () => {
    expect(namedProviderGapKind("anything from NOTION about Q3?", ctx(EpisodeKind.EMAIL_THREAD)))
      .toBe(EpisodeKind.DOCUMENT);
  });
});
