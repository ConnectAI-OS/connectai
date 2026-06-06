import { describe, expect, it } from "vitest";
import {
  quickBooksKnownForbiddenStrings,
  quickBooksProofCases,
  validateQuickBooksProofAnswer,
} from "./quickbooks-proof-fixtures.js";

describe("QuickBooks proof fixtures", () => {
  it("includes QuickBooks-only and mixed proof cases", () => {
    expect(quickBooksProofCases.map((c) => c.name)).toEqual([
      "quickbooks-only-query-proof",
      "mixed-data-query-proof",
    ]);
  });

  it("stores only derived fixture text", () => {
    const text = quickBooksProofCases
      .flatMap((proofCase) => proofCase.records)
      .map((record) => record.text)
      .join("\n");
    for (const forbidden of quickBooksKnownForbiddenStrings) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("validates required citations and providers", () => {
    const [quickBooksOnly] = quickBooksProofCases;
    expect(quickBooksOnly).toBeDefined();
    const answer =
      "QuickBooks shows AR and AP signals. " +
      "[QUICKBOOKS_ONLINE:Invoice:9001] [QUICKBOOKS_ONLINE:BillPayment:9002]";
    expect(validateQuickBooksProofAnswer(quickBooksOnly!, answer)).toEqual({
      ok: true,
      missingCitations: [],
      missingProviders: [],
    });
  });
});
