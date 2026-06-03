// Unit: the M10 procedural extractor's CONSERVATIVE two-gate classifier (no DB,
// no network). Asserts the deterministic pre-gate (isProcedurePassage) is stingy
// (an ordinary email does NOT pass), and that extractProcedures only spends the
// LLM when the pre-gate passes, parses the model output, and stripEmails-guards
// the title/statement. Proves "under-derive over spam".
//
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import {
  isProcedurePassage,
  parseExtractedProcedures,
  deriveProcedureKey,
  extractProcedures,
} from "../../src/application/services/ingest/procedural-synthesize.js";
import type { IngestDispatch } from "../../src/application/services/ingest/ingest-gmail.js";

const RECORD = {
  derived: "",
  breadcrumb: { provider: "GMAIL", externalId: "thread-1", permalink: "https://x" },
  occurredAt: new Date("2026-05-20T10:00:00Z"),
  connectorId: "gmail",
};

describe("isProcedurePassage (the conservative pre-gate)", () => {
  it("passes a standing policy passage (policy cue + normative cue)", () => {
    expect(
      isProcedurePassage("Our refund policy is that we refund customers within 30 days of purchase."),
    ).toBe(true);
    expect(
      isProcedurePassage("As a rule we always offer a replacement under the warranty."),
    ).toBe(true);
  });

  it("does NOT pass an ordinary email (no standing rule)", () => {
    expect(isProcedurePassage("A customer asked when their order would ship.")).toBe(false);
    // A passing mention of 'refund' as a one-off event, not a standing rule.
    expect(isProcedurePassage("The owner issued a refund to one upset customer yesterday.")).toBe(
      // 'refund' (policy cue) + 'issued' is not a normative cue, but 'we issue' is;
      // this phrasing has neither a normative standing cue word -> false.
      false,
    );
  });

  it("does NOT pass a passage with a normative cue but no policy cue", () => {
    expect(isProcedurePassage("We always reply to investors within a day.")).toBe(
      // no policy/procedure cue word -> the pre-gate stays closed (conservative).
      false,
    );
  });
});

describe("parseExtractedProcedures", () => {
  it("parses a single record, tolerates code fences, caps at 1", () => {
    expect(parseExtractedProcedures('[{"title":"Refund policy","statement":"30 days."}]')).toEqual([
      { title: "Refund policy", statement: "30 days." },
    ]);
    expect(parseExtractedProcedures("```json\n[{\"title\":\"T\",\"statement\":\"S\"}]\n```")).toEqual([
      { title: "T", statement: "S" },
    ]);
    expect(parseExtractedProcedures("[]")).toEqual([]);
    expect(parseExtractedProcedures("not json")).toEqual([]);
    // More than one -> rejected by the .max(1) schema (returns []).
    expect(
      parseExtractedProcedures('[{"title":"A","statement":"x"},{"title":"B","statement":"y"}]'),
    ).toEqual([]);
  });
});

describe("deriveProcedureKey", () => {
  it("is stable, content-derived, topic-keyed, and namespaced (no PII)", () => {
    const a = deriveProcedureKey("Refund policy");
    const b = deriveProcedureKey("refund policy ");
    expect(a).toBe(b); // case/whitespace-insensitive: same topic -> same key
    expect(a.startsWith("gmail:policy:")).toBe(true);
    expect(deriveProcedureKey("Cancellation policy")).not.toBe(a);
  });
});

describe("extractProcedures (the two gates together)", () => {
  it("does NOT spend the LLM on a non-policy passage (pre-gate stops it)", async () => {
    const dispatch = vi.fn<IngestDispatch>();
    const out = await extractProcedures({
      workspaceId: "ws-1",
      record: { ...RECORD, derived: "A customer asked about delivery timing." },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled(); // no LLM spend on the common case
  });

  it("spends the LLM on a policy passage, parses + stripEmails-guards the result", async () => {
    const dispatch: IngestDispatch = async (): Promise<AppResult<{ finalText: string }>> =>
      ok({
        finalText: JSON.stringify([
          {
            title: "Refund policy",
            // A planted email the stripEmails guard must neutralize.
            statement: "We refund within 30 days; contact billing@acme.example to start.",
          },
        ]),
      });
    const out = await extractProcedures({
      workspaceId: "ws-1",
      record: {
        ...RECORD,
        derived: "Our refund policy is to always refund customers within 30 days of purchase.",
      },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.title).toBe("Refund policy");
    expect(out[0]?.statement).not.toContain("billing@acme.example"); // stripEmails fired
    expect(out[0]?.statement).toContain("[contact]");
    expect(out[0]?.procedureKey.startsWith("gmail:policy:")).toBe(true);
    expect(out[0]?.validFrom).toEqual(RECORD.occurredAt);
  });

  it("returns [] when the model declines (a policy passage that states no rule)", async () => {
    const dispatch: IngestDispatch = async () => ok({ finalText: "[]" });
    const out = await extractProcedures({
      workspaceId: "ws-1",
      record: { ...RECORD, derived: "There was some discussion of the refund policy, no decision." },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toEqual([]);
  });
});
