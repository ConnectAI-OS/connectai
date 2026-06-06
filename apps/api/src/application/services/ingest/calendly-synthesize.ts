// Calendly raw->derived synthesizer.
//
// The real `synthesize` injected into CalendlyConnector.read(). Given a scheduled event's transient
// raw fields and invitee Q&A context, it calls the F3 inference chokepoint (dispatchLLMCall, Ollama
// in local dev) to produce a CONCISE DERIVED summary of meeting cadence and relationship signal. The
// raw event name and invitee answers are the input to the LOCAL model only; the DERIVED output is the
// only thing returned and the only thing that ever reaches a durable LakeRecord / BrainFact.
//
// PRIVACY (.claude/rules/database.md section 2, load-bearing):
//   - The raw event name and question answers are seen ONLY here and are never returned verbatim.
//     CalendlyConnector.read() discards the raw input after this call.
//   - The connector does not pass invitee names or emails into this adapter; they go only into the
//     participants hash. If a Q&A answer itself contains an address, stripEmails removes it.
//   - The system prompt forbids the model from emitting event names, personal names, addresses,
//     verbatim questions, verbatim answers, or quotes.
//   - Defense in depth: exact raw event-name / Q&A snippets are removed from model output, and email
//     addresses are hard-stripped. Empty output falls back to body-free metadata.
//   - Warnings log only the error code, never raw text or provider error messages.
//
// LAYERING: lives in apps/api (not the connectors package) so the connectors package stays free of
// @connectai/inference. The dispatch fn is injected, so this is unit-testable with a mocked dispatch.

import type { CalendlySynthesize } from "@connectai/connections";
import type { IngestDispatch } from "./ingest-gmail.js";
import { stripEmails } from "./gmail-synthesize.js";

export const CALENDLY_SYNTHESIZE_SYSTEM_PROMPT =
  "You summarize a Calendly scheduled event into a CONCISE DERIVED summary for a company knowledge " +
  "base. Write 2 to 4 plain sentences describing meeting cadence, relationship signal, likely topic, " +
  "scheduling state, and any durable next-step context. " +
  "HARD PRIVACY RULES (follow exactly): do NOT include any email address; do NOT include any personal " +
  "name; do NOT copy the event name/title verbatim; do NOT copy invitee questions or answers verbatim; " +
  "do NOT quote the source. Refer to people only by role (e.g. \"the owner\", \"a customer\", " +
  "\"an invitee\") or generically. Output ONLY the derived summary as prose: no preamble, no quotes, " +
  "no lists of participants. If there is nothing meaningful, output one short generic scheduling " +
  "summary.";

type CalendlyInput = Parameters<CalendlySynthesize>[0];

function fallback(input: CalendlyInput): string {
  const when = input.event.startTime ? ` around ${input.event.startTime}` : "";
  const status = input.event.status ? ` (${input.event.status})` : "";
  return `Calendly scheduled event${when}${status} with ${input.event.activeInviteeCount} active invitee(s) (no durable summary derived).`;
}

function hasSummarizableRaw(input: CalendlyInput): boolean {
  if (input.event.name.trim().length > 0) return true;
  return input.invitees.some((invitee) =>
    invitee.questionsAndAnswers.some(
      (qa) => qa.question.trim().length > 0 || qa.answer.trim().length > 0,
    ),
  );
}

function buildUserMessage(input: CalendlyInput): string {
  const lines: string[] = [];
  if (input.event.name.trim()) {
    lines.push(`Event name (do not copy verbatim): ${input.event.name.trim()}`);
  }
  if (input.event.status) lines.push(`Event status: ${input.event.status}`);
  if (input.event.startTime) lines.push(`Starts: ${input.event.startTime}`);
  if (input.event.endTime) lines.push(`Ends: ${input.event.endTime}`);
  if (input.event.locationKind) lines.push(`Location kind: ${input.event.locationKind}`);
  lines.push(`Invitees: ${input.event.activeInviteeCount} active of ${input.event.inviteeCount} total`);

  const qaLines: string[] = [];
  input.invitees.forEach((invitee, inviteeIndex) => {
    const context: string[] = [];
    if (invitee.status) context.push(`status=${invitee.status}`);
    if (invitee.timezone) context.push(`timezone=${invitee.timezone}`);
    invitee.questionsAndAnswers.forEach((qa, qaIndex) => {
      const question = qa.question.trim();
      const answer = qa.answer.trim();
      if (!question && !answer) return;
      qaLines.push(
        `Invitee ${inviteeIndex + 1} Q${qaIndex + 1} (${context.join(", ") || "no status"}; do not copy verbatim):`,
      );
      if (question) qaLines.push(`Question: ${question}`);
      if (answer) qaLines.push(`Answer: ${answer}`);
    });
  });
  if (qaLines.length > 0) {
    lines.push("");
    lines.push("Invitee context (do not quote verbatim):");
    lines.push(...qaLines);
  }

  lines.push("");
  lines.push(
    "Write the 2-4 sentence DERIVED Calendly summary now (no event names, no personal names, no addresses, no verbatim questions or answers):",
  );
  return lines.join("\n");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectRawSnippets(input: CalendlyInput): string[] {
  const snippets = new Set<string>();
  const addOne = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed.length >= 8) snippets.add(trimmed.slice(0, 500));
  };
  const add = (value: string): void => {
    const trimmed = value.trim();
    addOne(trimmed);
    const emailStripped = stripEmails(trimmed).trim();
    addOne(emailStripped);
    for (const fragment of [trimmed, emailStripped].flatMap((candidate) =>
      candidate.split(/(?<=[.!?])\s+/),
    )) {
      addOne(fragment);
    }
  };
  add(input.event.name);
  for (const invitee of input.invitees) {
    for (const qa of invitee.questionsAndAnswers) {
      add(qa.question);
      add(qa.answer);
    }
  }
  return Array.from(snippets);
}

function stripRawSnippets(text: string, snippets: readonly string[]): string {
  let cleaned = text;
  for (const snippet of snippets) {
    cleaned = cleaned.replace(new RegExp(escapeRegex(snippet), "gi"), "[redacted]");
  }
  return cleaned;
}

export function makeOllamaCalendlySynthesize(deps: {
  workspaceId: string;
  dispatch: IngestDispatch;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): CalendlySynthesize {
  const onWarn = deps.onWarn ?? (() => {});
  const maxTokens = deps.maxTokens ?? 320;

  return async (input) => {
    if (!hasSummarizableRaw(input)) {
      return fallback(input);
    }

    const llm = await deps.dispatch({
      workspaceId: deps.workspaceId,
      system: CALENDLY_SYNTHESIZE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserMessage(input) }],
      kind: "synthesis",
      maxTokens,
    });

    if (!llm.ok) {
      onWarn(`calendly synthesize failed: ${llm.error.code}`);
      return fallback(input);
    }

    const snippets = collectRawSnippets(input);
    const derived = stripRawSnippets(stripEmails(llm.data.finalText), snippets).trim();
    return derived.length === 0 ? fallback(input) : derived;
  };
}
