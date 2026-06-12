// Unit: the T6/ED-10 preference miner's CONSERVATIVE two-gate classifier (no DB,
// no network). Asserts the deterministic pre-gate (isPreferencePassage) is stingy
// (an ordinary transactional email does NOT pass), that extractPreferences only
// spends the LLM when the pre-gate passes, parses the model output, caps at 2, and
// stripEmails-guards the topic/statement. Proves "under-derive over spam".
//
// No em dashes (CLAUDE.md).

import { describe, expect, it, vi } from "vitest";
import { ok, type AppResult } from "@connectai/result";
import {
  isPreferencePassage,
  parseExtractedPreferences,
  derivePreferenceKey,
  extractPreferences,
} from "../../src/application/services/ingest/preference-synthesize.js";
import type { IngestDispatch } from "../../src/application/services/ingest/ingest-gmail.js";

const RECORD = {
  derived: "",
  breadcrumb: { provider: "GMAIL", externalId: "thread-1", permalink: "https://x" },
  occurredAt: new Date("2026-05-20T10:00:00Z"),
  connectorId: "gmail",
};

describe("isPreferencePassage (the conservative pre-gate)", () => {
  it("passes a standing owner-preference passage (a preference / directive cue)", () => {
    expect(
      isPreferencePassage("Going forward the owner prefers short, direct replies to investors."),
    ).toBe(true);
    expect(isPreferencePassage("From now on, please cc me on anything over $500.")).toBe(true);
    expect(isPreferencePassage("The owner likes a casual tone and signs off as 'Best'.")).toBe(true);
  });

  it("does NOT pass an ordinary transactional email (no standing preference)", () => {
    expect(isPreferencePassage("A customer asked when their order would ship.")).toBe(false);
    expect(isPreferencePassage("The invoice for March was sent to the client.")).toBe(false);
    // A non-array model summary string is the common stub fallback; it must not pass.
    expect(isPreferencePassage("A customer discussed an annual renewal.")).toBe(false);
  });
});

describe("parseExtractedPreferences", () => {
  it("parses up to two records, tolerates code fences, rejects >2 and junk", () => {
    expect(
      parseExtractedPreferences(
        '[{"topic":"Reply length","statement":"The owner prefers short replies.","confidence":0.8}]',
      ),
    ).toEqual([
      { topic: "Reply length", statement: "The owner prefers short replies.", confidence: 0.8 },
    ]);
    expect(
      parseExtractedPreferences(
        '```json\n[{"topic":"T","statement":"S","confidence":0.5}]\n```',
      ),
    ).toEqual([{ topic: "T", statement: "S", confidence: 0.5 }]);
    expect(parseExtractedPreferences("[]")).toEqual([]);
    expect(parseExtractedPreferences("not json")).toEqual([]);
    // A bare summary string with no JSON array (the common stub fallback) -> [].
    expect(parseExtractedPreferences("A customer discussed an annual renewal.")).toEqual([]);
    // More than two -> rejected by the .max(2) schema (returns []).
    expect(
      parseExtractedPreferences(
        '[{"topic":"A","statement":"x","confidence":0.5},{"topic":"B","statement":"y","confidence":0.5},{"topic":"C","statement":"z","confidence":0.5}]',
      ),
    ).toEqual([]);
    // Missing confidence -> rejected.
    expect(parseExtractedPreferences('[{"topic":"A","statement":"x"}]')).toEqual([]);
  });
});

describe("derivePreferenceKey", () => {
  it("is stable, content-derived, topic-keyed, and namespaced (no PII)", () => {
    const a = derivePreferenceKey("Reply length");
    const b = derivePreferenceKey("reply length ");
    expect(a).toBe(b); // case/whitespace-insensitive: same topic -> same key
    expect(a.startsWith("gmail:preference:")).toBe(true);
    expect(derivePreferenceKey("Sign-off")).not.toBe(a);
    // Namespaced distinctly from the policy miner so the two never collide.
    expect(a.includes(":policy:")).toBe(false);
  });
});

describe("extractPreferences (the two gates together)", () => {
  it("does NOT spend the LLM on a non-preference passage (pre-gate stops it)", async () => {
    const dispatch = vi.fn<IngestDispatch>();
    const out = await extractPreferences({
      workspaceId: "ws-1",
      record: { ...RECORD, derived: "A customer asked about delivery timing." },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled(); // no LLM spend on the common case
  });

  it("spends the LLM on a preference passage, parses + stripEmails-guards the result", async () => {
    const dispatch: IngestDispatch = async (): Promise<AppResult<{ finalText: string }>> =>
      ok({
        finalText: JSON.stringify([
          {
            topic: "Escalation",
            // A planted email the stripEmails guard must neutralize.
            statement: "The owner prefers to be looped in via owner@acme.example on anything urgent.",
            confidence: 0.82,
          },
        ]),
      });
    const out = await extractPreferences({
      workspaceId: "ws-1",
      record: {
        ...RECORD,
        derived: "From now on the owner prefers to be looped in on anything urgent.",
      },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.topic).toBe("Escalation");
    expect(out[0]?.statement).not.toContain("owner@acme.example"); // stripEmails fired
    expect(out[0]?.statement).toContain("[contact]");
    expect(out[0]?.confidence).toBe(0.82);
    expect(out[0]?.preferenceKey.startsWith("gmail:preference:")).toBe(true);
    expect(out[0]?.occurredAt).toEqual(RECORD.occurredAt);
  });

  it("returns [] when the model declines (a cue-word passage that states no preference)", async () => {
    const dispatch: IngestDispatch = async () => ok({ finalText: "[]" });
    const out = await extractPreferences({
      workspaceId: "ws-1",
      record: { ...RECORD, derived: "We always appreciate prompt payment, thanks." },
      dispatch,
      validFrom: new Date(),
    });
    expect(out).toEqual([]);
  });

  it("yields [] (no throw) when dispatch fails", async () => {
    const onWarn = vi.fn();
    const dispatch: IngestDispatch = async () =>
      ({ ok: false, error: { code: "INFERENCE_FAILED", message: "boom" } }) as AppResult<{
        finalText: string;
      }>;
    const out = await extractPreferences({
      workspaceId: "ws-1",
      record: { ...RECORD, derived: "The owner prefers concise updates going forward." },
      dispatch,
      validFrom: new Date(),
      onWarn,
    });
    expect(out).toEqual([]);
    expect(onWarn).toHaveBeenCalledOnce();
  });
});
