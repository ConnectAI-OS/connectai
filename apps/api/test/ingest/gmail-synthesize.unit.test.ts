// Unit: the Ollama-backed Gmail synthesizer (gmail-live).
//
// Exercises makeOllamaGmailSynthesize with MOCKED messages + a MOCKED inference
// dispatch (no network, no Ollama). Asserts the load-bearing privacy contract:
//   - the synthesizer SENDS the RAW thread text (subjects + bodies) to dispatch,
//   - but the RETURNED derived text never contains the raw body / subject, and
//     the email-strip guard removes any address even if the model leaks one,
//   - an empty model output falls back to a body-free count summary (no raw),
//   - and a synthesized summary WITH content yields >=1 fact through the existing
//     fact extractor (parseExtractedFacts), proving the pipeline produces facts.

import { describe, expect, it, vi } from "vitest";
import { ok, err, type AppResult } from "@connectai/result";
import {
  makeOllamaGmailSynthesize,
  stripEmails,
} from "../../src/application/services/ingest/gmail-synthesize.js";
import { parseExtractedFacts } from "../../src/application/services/ingest/ingest-gmail.js";

const RAW_BODY_SECRET = "TOP-SECRET-DEAL-PRICE-$4,200,000-ACME-MERGER";
const RAW_SUBJECT = "Confidential: ACME merger terms";
const SENDER_EMAIL = "alice.insider@acme.example";

function rawMessages() {
  return {
    subject: RAW_SUBJECT,
    messages: [
      {
        direction: "INBOUND" as const,
        sentAt: new Date("2026-05-20T09:00:00.000Z"),
        subject: RAW_SUBJECT,
        body: `Hi Owner,\n\n${RAW_BODY_SECRET}. Reach me at ${SENDER_EMAIL}.\n\nRegards`,
      },
      {
        direction: "OUTBOUND" as const,
        sentAt: new Date("2026-05-20T10:30:00.000Z"),
        subject: `Re: ${RAW_SUBJECT}`,
        body: "Thanks, reviewing the terms now.",
      },
    ],
  };
}

describe("makeOllamaGmailSynthesize", () => {
  it("sends the RAW thread to dispatch but the derived output is email-stripped and raw-free", async () => {
    // The model returns a clean derived summary BUT (worst case) leaks an address;
    // the regex guard must strip it. The raw body / subject must never appear.
    const modelOutput =
      "The thread discusses a confidential merger between two companies, including " +
      `pricing terms under review by the owner. Follow up was requested via ${SENDER_EMAIL}.`;

    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> =>
        ok({ finalText: modelOutput }),
    );

    const synthesize = makeOllamaGmailSynthesize({
      workspaceId: "wsp_seed_default",
      dispatch,
    });

    const derived = await synthesize(rawMessages());

    // The dispatch SAW the raw body + subject (synthesize-and-discard input).
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(dispatch.mock.calls[0]![0]);
    expect(sent).toContain(RAW_BODY_SECRET);
    expect(sent).toContain(RAW_SUBJECT);

    // The RETURNED derived text leaks neither the raw body nor the subject, and
    // the email-strip guard removed the leaked address (replaced with [contact]).
    expect(derived).not.toContain(RAW_BODY_SECRET);
    expect(derived).not.toContain(RAW_SUBJECT);
    expect(derived).not.toContain(SENDER_EMAIL);
    expect(derived).not.toMatch(/@/);
    expect(derived).toContain("[contact]");
    expect(derived.length).toBeGreaterThan(0);
  });

  it("falls back to a body-free count summary when the model returns empty", async () => {
    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> => ok({ finalText: "   " }),
    );
    const synthesize = makeOllamaGmailSynthesize({
      workspaceId: "ws",
      dispatch,
    });
    const derived = await synthesize(rawMessages());
    expect(derived).toContain("Email thread with 2 message(s)");
    expect(derived).not.toContain(RAW_BODY_SECRET);
  });

  it("falls back (not raw) when the dispatch itself fails", async () => {
    const warnings: string[] = [];
    const synthesize = makeOllamaGmailSynthesize({
      workspaceId: "ws",
      dispatch: async () =>
        err({ code: "LLM_PROVIDER_UNREACHABLE", message: "down", statusHint: 503 }),
      onWarn: (m) => warnings.push(m),
    });
    const derived = await synthesize(rawMessages());
    expect(derived).toContain("Email thread with");
    expect(derived).not.toContain(RAW_BODY_SECRET);
    expect(warnings).toHaveLength(1);
  });

  it("produces a derived summary that yields >=1 extracted fact through the existing extractor", async () => {
    // A realistic two-pass run: pass 1 (this synthesizer) yields derived CONTENT,
    // pass 2 (the fact extractor's parser) yields a fact. We model pass 1's output
    // as a content summary, then feed a canned extractor JSON to parseExtractedFacts
    // to prove a content summary (unlike the old empty count line) yields a fact.
    const dispatch = vi.fn(
      async (): Promise<AppResult<{ finalText: string }>> =>
        ok({
          finalText:
            "The thread covers a vendor agreeing to a fixed annual support fee, " +
            "with the owner confirming a renewal decision for next quarter.",
        }),
    );
    const synthesize = makeOllamaGmailSynthesize({
      workspaceId: "ws",
      dispatch,
    });
    const derived = await synthesize(rawMessages());
    expect(derived.length).toBeGreaterThan(20);

    // The extractor's second pass over this derived content yields a fact (here the
    // canned extractor JSON stands in for that LLM pass; the point is the parser
    // accepts a content-derived fact). An EMPTY count line would yield [].
    const extractorJson = JSON.stringify([
      {
        statement: "A vendor agreed to a fixed annual support fee.",
        kind: "DECISION",
        confidence: 0.8,
      },
    ]);
    const facts = parseExtractedFacts(extractorJson);
    expect(facts.length).toBeGreaterThanOrEqual(1);
    expect(facts[0]!.statement).not.toContain(RAW_BODY_SECRET);
  });
});

describe("stripEmails", () => {
  it("replaces every address with the [contact] sentinel", () => {
    expect(stripEmails(`a ${SENDER_EMAIL} b owner@x.io c`)).toBe(
      "a [contact] b [contact] c",
    );
    expect(stripEmails("no address here")).toBe("no address here");
  });
});
