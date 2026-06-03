// Gmail raw->derived synthesizer (gmail-live).
//
// The real `synthesize` injected into GmailConnector.read(). Given a thread's
// RAW messages (subjects + bodies), it calls the F3 inference chokepoint
// (dispatchLLMCall, Ollama in local dev) to produce a CONCISE DERIVED summary of
// what the thread is ABOUT and any durable facts (commitments, dates, decisions,
// amounts, topics). The raw text is the input to the LOCAL model only; the
// DERIVED output is the only thing returned (and the only thing that ever reaches
// a durable LakeRecord / BrainFact).
//
// PRIVACY (.claude/rules/database.md section 2, load-bearing):
//   - The raw subjects + bodies are seen ONLY here (inside synthesize) and are
//     never returned. GmailConnector.read() discards the raw input after this.
//   - Sending raw text to the LOCAL Ollama instance is the synthesize-and-discard
//     step: local, not a third party, allowed. Only the derived OUTPUT is kept.
//   - The system prompt forbids the model from emitting any email address,
//     personal name, raw subject line, or verbatim quote: it must refer to people
//     by role / generically and output derived statements only.
//   - DEFENSE IN DEPTH: after the model returns, a regex hard-strips any email
//     address from the derived text (names cannot be regexed reliably; the email
//     strip is the backstop so no address can ever reach a durable BrainFact).
//   - If the model returns empty / fails, we fall back to a body-free count
//     summary (NEVER the raw text).
//
// LAYERING: this lives in apps/api (not the connectors package) so the connectors
// package stays free of @connectai/inference. The dispatch fn is INJECTED, so this
// is unit-testable with a mocked dispatch (no network, no Ollama).

import type { GmailSynthesize } from "@connectai/connections";
import type { IngestDispatch } from "./ingest-gmail.js";

// The system prompt that drives the derived summary. It is explicit about the
// privacy constraints because the model is the first line of defense (the regex
// email-strip below is the second).
export const SYNTHESIZE_SYSTEM_PROMPT =
  "You summarize an email thread into a CONCISE DERIVED summary for a company " +
  "knowledge base. Write 2 to 4 plain sentences describing what the thread is " +
  "ABOUT and any durable facts worth remembering (commitments, dates, decisions, " +
  "amounts, topics, next steps). " +
  "HARD PRIVACY RULES (follow exactly): do NOT include any email address; do NOT " +
  "include any personal name; do NOT copy the subject line verbatim; do NOT quote " +
  "any sentence from the messages verbatim. Refer to people only by role (e.g. " +
  '"the sender", "the owner", "a customer", "a vendor") or generically. Output ' +
  "ONLY the derived summary as prose: no preamble, no quotes, no email headers, no " +
  "lists of participants. If there is nothing meaningful, output a single short " +
  "sentence describing the thread topic generically.";

// Matches an email address. Used to HARD-STRIP any address the model may have
// leaked into the derived text (defense in depth). Global so every occurrence is
// replaced. Mirrors the pattern in the task brief.
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g;

/** Replace every email address in `text` with the "[contact]" sentinel. */
export function stripEmails(text: string): string {
  return text.replace(EMAIL_RE, "[contact]");
}

// Render the raw thread (subjects + bodies) into the model's user message. This
// string is TRANSIENT: it exists only for the duration of the dispatch call and
// is never returned or persisted.
function buildSynthesisUserMessage(input: {
  subject?: string | null;
  messages: ReadonlyArray<{
    direction: "INBOUND" | "OUTBOUND";
    subject?: string | null;
    body: string;
  }>;
}): string {
  const subject = input.subject ?? input.messages[0]?.subject ?? null;
  const lines: string[] = [];
  if (subject) lines.push(`Subject (do not copy verbatim): ${subject}`);
  lines.push("");
  input.messages.forEach((message, index) => {
    const who = message.direction === "OUTBOUND" ? "owner" : "other party";
    const body = message.body.trim();
    if (body.length === 0) return;
    lines.push(`Message ${index + 1} (from the ${who}):`);
    lines.push(body);
    lines.push("");
  });
  lines.push(
    "Write the 2-4 sentence DERIVED summary now (no names, no addresses, no verbatim quotes):",
  );
  return lines.join("\n");
}

/** Body-free fallback when the model returns nothing usable (never leaks raw). */
function countFallback(messages: ReadonlyArray<unknown>): string {
  return `Email thread with ${messages.length} message(s) (no durable summary derived).`;
}

/**
 * Build a `GmailSynthesize` backed by the injected inference dispatch (Ollama in
 * local dev). The returned fn is what you pass as `buildServerConnectors({
 * gmailSynthesize })`. It sends the RAW thread text to the LOCAL model and
 * returns the DERIVED, email-stripped summary; raw text never leaves this scope.
 */
export function makeOllamaGmailSynthesize(deps: {
  workspaceId: string;
  dispatch: IngestDispatch;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): GmailSynthesize {
  const onWarn = deps.onWarn ?? (() => {});
  const maxTokens = deps.maxTokens ?? 320;

  return async (input) => {
    const messages = input.messages.filter((m) => m.body.trim().length > 0);
    if (messages.length === 0) {
      return countFallback(input.messages);
    }

    const llm = await deps.dispatch({
      workspaceId: deps.workspaceId,
      system: SYNTHESIZE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: buildSynthesisUserMessage({
            subject: input.subject ?? null,
            messages,
          }),
        },
      ],
      kind: "synthesis",
      maxTokens,
    });

    if (!llm.ok) {
      onWarn(`synthesize failed: ${llm.error.code}: ${llm.error.message}`);
      return countFallback(input.messages);
    }

    // DEFENSE IN DEPTH: hard-strip any email address the model may have leaked,
    // then trim. If the result is empty (model returned nothing usable), fall
    // back to the body-free count summary rather than returning an empty string.
    const derived = stripEmails(llm.data.finalText).trim();
    if (derived.length === 0) {
      return countFallback(input.messages);
    }
    return derived;
  };
}
