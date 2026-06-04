// Generic raw->derived text synthesizer for the connector-platform connectors (Granola / Slack /
// Notion). Same shape and privacy posture as makeOllamaGmailSynthesize, but for connectors whose raw
// material is a single text blob (a meeting transcript, a chat thread, a document body). The raw text
// is the input to the LOCAL model ONLY; the DERIVED, email-stripped output is the only thing returned
// and the only thing that ever reaches a durable LakeRecord / BrainFact.
//
// PRIVACY (.claude/rules/database.md section 2, load-bearing):
//   - The raw text is seen ONLY here (inside the synthesizer) and is never returned. The connector's
//     read() discards it after this call (synthesize-and-discard).
//   - Sending raw text to the LOCAL Ollama instance is allowed (local, not a third party); only the
//     derived OUTPUT is kept.
//   - The system prompt forbids the model from emitting any email address, personal name, verbatim
//     title, or quote; a regex hard-strips any email address from the output as a backstop.
//   - On empty / failed output we fall back to a body-free sentinel, never the raw text.
//
// LAYERING: lives in apps/api (not the connectors package) so the connectors package stays free of
// @connectai/inference. The dispatch fn is INJECTED, so this is unit-testable with a mocked dispatch.

import type { IngestDispatch } from "./ingest-gmail.js";
import { stripEmails } from "./gmail-synthesize.js";

export const TEXT_SYNTHESIZE_SYSTEM_PROMPT =
  "You summarize a piece of source content (a meeting transcript, a chat thread, or a document) into " +
  "a CONCISE DERIVED summary for a company knowledge base. Write 2 to 5 plain sentences describing " +
  "what it is ABOUT and any durable facts worth remembering (commitments, decisions, dates, amounts, " +
  "owners by role, topics, next steps). " +
  "HARD PRIVACY RULES (follow exactly): do NOT include any email address; do NOT include any personal " +
  "name; do NOT copy any title or sentence verbatim; do NOT quote the source. Refer to people only by " +
  'role (e.g. "the owner", "a teammate", "a customer") or generically. Output ONLY the derived summary ' +
  "as prose: no preamble, no quotes, no lists of participants. If there is nothing meaningful, output " +
  "a single short sentence describing the topic generically.";

// Body-free fallback when the model returns nothing usable (never leaks raw).
function fallback(): string {
  return "Source content ingested (no durable summary derived).";
}

/**
 * Build a generic text synthesizer backed by the injected inference dispatch (Ollama in local dev).
 * The returned fn is assignable to GranolaSynthesize / SlackSynthesize / NotionSynthesize (all are
 * `(input: { text }) => string | Promise<string>`), so it is passed as the connector's `synthesize`
 * by the live factory. It sends the RAW text to the LOCAL model and returns the DERIVED,
 * email-stripped summary; the raw text never leaves this scope.
 */
export function makeOllamaTextSynthesize(deps: {
  workspaceId: string;
  dispatch: IngestDispatch;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): (input: { text: string }) => Promise<string> {
  const onWarn = deps.onWarn ?? (() => {});
  const maxTokens = deps.maxTokens ?? 320;

  return async (input) => {
    const text = input.text.trim();
    if (text.length === 0) return fallback();

    const llm = await deps.dispatch({
      workspaceId: deps.workspaceId,
      system: TEXT_SYNTHESIZE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: `Source content (do not copy verbatim):\n\n${text}\n\nWrite the 2-5 sentence DERIVED summary now (no names, no addresses, no verbatim quotes):`,
        },
      ],
      kind: "synthesis",
      maxTokens,
    });

    if (!llm.ok) {
      onWarn(`text synthesize failed: ${llm.error.code}: ${llm.error.message}`);
      return fallback();
    }

    // DEFENSE IN DEPTH: hard-strip any email the model may have leaked, then trim. Empty -> fallback.
    const derived = stripEmails(llm.data.finalText).trim();
    return derived.length === 0 ? fallback() : derived;
  };
}
