// Unit (CON-26): the broad-temporal detector that gates the recency FALLBACK. A broad, anchorless
// temporal question ("what has changed recently", "what's new", "catch me up") must be recognized so
// the router can dispatch the recent_activity digest instead of hard-declining no-grounding. The
// detector runs ONLY after the primary plan grounded nothing, so the bar is: reliably MATCH the
// recency-digest question class, and NOT match a plainly non-temporal fresh question (which should
// keep its own decline texture rather than getting a recency digest).
//
// Pure function, no DB / no network. No em dashes (CLAUDE.md).

import { describe, expect, it } from "vitest";

const { __isBroadTemporalQuery_FOR_TESTS: isBroadTemporalQuery } = await import(
  "../../src/application/services/query/router.js"
);

describe("isBroadTemporalQuery (CON-26 recency fallback gate)", () => {
  it("matches the demo CEO stretch question and its natural variants", () => {
    const positives = [
      "What has changed across the company recently that I should know about?",
      "What's new?",
      "Whats new this week?",
      "Catch me up.",
      "Catch me up on the company.",
      "Bring me up to speed.",
      "Anything new I should know?",
      "Any updates?",
      "Any changes since last week?",
      "Update me in.",
      "What's the latest?",
      "What happened recently?",
      "Show me recent activity.",
      "What is going on?",
    ];
    for (const q of positives) {
      expect(isBroadTemporalQuery(q), q).toBe(true);
    }
  });

  it("does NOT match plainly non-temporal, anchored questions", () => {
    const negatives = [
      "What is our current MRR?",
      "Which customers are at churn risk and why?",
      "What is blocking the mobile app launch?",
      "What do I need to know to close the Acme renewal?",
      "How many emails did I receive this year?",
      "Who emails me most?",
      "What is our refund policy?",
    ];
    for (const q of negatives) {
      expect(isBroadTemporalQuery(q), q).toBe(false);
    }
  });
});
