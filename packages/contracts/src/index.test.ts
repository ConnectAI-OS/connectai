import { describe, expect, it } from "vitest";
import {
  answerEnvelopeSchema,
  connectionSummarySchema,
  insightActionCardSchema,
  ledgerEntrySchema
} from "./index";

describe("contract invariants", () => {
  it("rejects executable cards without an explicit proposed action", () => {
    const result = insightActionCardSchema.safeParse({
      id: "card_missing_action",
      kind: "executable_proposal",
      priority: "urgent",
      title: "Missing action",
      noticed: "A derived operational pattern was detected.",
      rationale: "The founder should review this.",
      confidence: {
        score: 0.7,
        label: "Medium",
        tone: "info",
        rationale: "Enough derived evidence exists for review."
      },
      freshness: {
        state: "fresh",
        asOf: "2026-05-29T16:00:00.000Z",
        explanation: "Recently derived."
      },
      coverage: {
        completeness: "partial",
        windowStart: "2026-05-22T16:00:00.000Z",
        windowEnd: "2026-05-29T16:00:00.000Z",
        sources: [
          {
            provider: "gmail",
            status: "covered",
            note: "Recent derived summaries are covered."
          }
        ],
        summary: "Recent derived summaries only."
      },
      citations: [
        {
          id: "cit_contract",
          title: "Derived source summary",
          provider: "gmail",
          breadcrumb: {
            provider: "gmail",
            sourceType: "thread_summary",
            sourceRefHash: "hash_contract",
            capturedAt: "2026-05-29T16:00:00.000Z",
            safeLabel: "Derived summary",
            privacy: "derived_durable_raw_ephemeral"
          },
          derivedSummary: "A derived summary without raw communication content.",
          freshness: {
            state: "fresh",
            asOf: "2026-05-29T16:00:00.000Z",
            explanation: "Recently derived."
          },
          confidence: {
            score: 0.7,
            label: "Medium",
            tone: "info",
            rationale: "Enough derived evidence exists for review."
          }
        }
      ],
      status: "open"
    });

    expect(result.success).toBe(false);
  });

  it("requires grounded answers to include an answer body", () => {
    const result = answerEnvelopeSchema.safeParse({
      id: "answer_missing",
      mode: "grounded",
      question: "What changed?",
      citations: [],
      freshness: {
        state: "unknown",
        asOf: "2026-05-29T16:00:00.000Z",
        explanation: "No derived context available."
      },
      coverage: {
        completeness: "unavailable",
        windowStart: "2026-05-22T16:00:00.000Z",
        windowEnd: "2026-05-29T16:00:00.000Z",
        sources: [
          {
            provider: "system",
            status: "missing",
            note: "No source coverage."
          }
        ],
        summary: "No coverage."
      },
      confidence: {
        score: 0,
        label: "None",
        tone: "neutral",
        rationale: "No sources."
      },
      generatedAt: "2026-05-29T16:00:00.000Z"
    });

    expect(result.success).toBe(false);
  });

  it("accepts all defined connection health states", () => {
    for (const health of [
      "connected",
      "needs_attention",
      "recommended_gap",
      "unavailable",
      "reconnecting"
    ]) {
      const result = connectionSummarySchema.safeParse({
        id: `conn_${health}`,
        provider: "gmail",
        label: "Gmail",
        mechanism: "api",
        health,
        capabilities: ["read"],
        privacy: "derived_durable_raw_ephemeral",
        planned: false
      });
      expect(result.success).toBe(true);
    }
  });

  it("keeps ledger rows redacted and attributable", () => {
    const result = ledgerEntrySchema.safeParse({
      id: "ledger_contract",
      occurredAt: "2026-05-29T16:00:00.000Z",
      stage: "founder_decision",
      actor: "workspace_owner",
      connector: "gmail",
      title: "Founder reviewed proposed action",
      status: "approved",
      redactedInputSummary: "Approved a redacted draft preview after review.",
      integrityHash: "hash_ledger_contract"
    });

    expect(result.success).toBe(true);
  });
});

