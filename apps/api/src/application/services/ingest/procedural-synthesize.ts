// Procedural extraction (M10, AC-5; REQ-U5). The missing populate path for the
// ProceduralRecord store behind lookup_policy. During ingest, when a derived
// passage is genuinely POLICY / PROCEDURE-like (a refund policy, a how-we-handle-X
// playbook, a stated SLA, a standing preference-as-rule), this derives ONE
// ProceduralRecord as a DERIVED, no-PII statement with status PROPOSED.
//
// SR-5 (binding): a freshly-derived procedure is NEVER authoritative. It is
// written status:PROPOSED. lookup_policy DECLINES while only PROPOSED drafts
// exist; only an owner CONFIRM/EDIT (AC-7, the learning thread) promotes a draft
// to APPROVED authoritative. So a derived draft can never silently become the
// answer to "what is our refund policy".
//
// CONSERVATIVE CLASSIFIER (load-bearing, "under-derive over spam"): the
// extractor is deliberately stingy. A two-gate design:
//   1. a deterministic keyword PRE-GATE (isProcedurePassage) over the derived
//      text: the passage must read like a STANDING RULE (contains a policy/
//      procedure cue word AND a normative/standing cue), not a one-off event.
//      A thread that merely mentions "refund" once in passing does NOT pass.
//   2. only if the pre-gate passes do we spend an LLM classify+extract call. The
//      model is told to return [] for anything that is not a durable, generally-
//      applicable company policy/procedure (it returns 0 or 1 record, never a
//      list of speculative rules). The model output is stripEmails-guarded.
// The pre-gate keeps the common email (no LLM call, no record) cheap and quiet;
// the LLM second gate stops the keyword pre-gate from over-firing on a passage
// that happens to contain a cue word but states no rule.
//
// PRIVACY (.claude/rules/database.md sections 2/3): the ONLY input is the
// connector's already-derived `derived` summary (raw bodies/subjects/names were
// synthesize-and-discarded at the read boundary). The system prompt forbids the
// model from echoing any name/address/subject/raw quote, and every emitted
// title/statement is stripEmails-guarded before it can become durable. Each
// ProceduralRecord carries the source breadcrumb so an agent can re-fetch live.
//
// No em dashes (CLAUDE.md).

import { z } from "zod";
import type { AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import { stripEmails } from "./gmail-synthesize.js";
import type { IngestDispatch } from "./ingest-gmail.js";

/** An extracted policy/procedure: a DERIVED title + statement (no PII). */
export interface ExtractedProcedure {
  readonly title: string;
  readonly statement: string;
}

/** A procedure ready to persist: the extracted procedure + key + breadcrumb + validFrom. */
export interface ProcedureToPersist extends ExtractedProcedure {
  /** Stable, content-derived, no-PII key (deriveProcedureKey). */
  readonly procedureKey: string;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly validFrom: Date;
}

// Policy/procedure CUE words: the passage is about a rule, policy, or playbook.
const POLICY_CUES = [
  "policy",
  "policies",
  "procedure",
  "refund",
  "return",
  "cancellation",
  "cancel",
  "warranty",
  "sla",
  "guarantee",
  "playbook",
  "process for",
  "how we handle",
  "how we usually",
  "standard practice",
  "terms",
];

// NORMATIVE / STANDING cues: the passage states an always-true RULE, not a
// one-off event. This is what separates "we issued a refund to a customer" (an
// event, NOT a procedure) from "our policy is to refund within 30 days" (a rule).
const NORMATIVE_CUES = [
  "always",
  "we offer",
  "we provide",
  "we allow",
  "we require",
  "we issue",
  "we do not",
  "we don't",
  "we never",
  "must",
  "should",
  "standard",
  "our policy",
  "the policy",
  "as a rule",
  "by default",
  "within",
  "up to",
  "no later than",
];

/**
 * The deterministic pre-gate. A derived passage looks like a standing policy/
 * procedure when it contains BOTH a policy cue word AND a normative/standing cue
 * (so it reads as a generally-applicable rule, not a one-off mention). Cheap,
 * conservative, and runs BEFORE any LLM spend. Returns false for the common case
 * (an ordinary email), so most ingest does NOT derive a procedure.
 */
export function isProcedurePassage(derived: string): boolean {
  const text = derived.toLowerCase();
  const hasPolicyCue = POLICY_CUES.some((c) => text.includes(c));
  if (!hasPolicyCue) return false;
  const hasNormativeCue = NORMATIVE_CUES.some((c) => text.includes(c));
  return hasNormativeCue;
}

// The classifier+extractor system prompt. It is told to be CONSERVATIVE: return
// [] unless the passage states a durable, generally-applicable company policy or
// procedure (a refund policy, an SLA, a standing how-we-handle-X rule). It returns
// at most ONE record. It must never echo a name/address/subject/raw quote.
export const PROCEDURAL_SYSTEM_PROMPT =
  "You extract a durable company POLICY or PROCEDURE from a DERIVED summary, if " +
  "and only if the summary states a generally-applicable standing rule (for " +
  "example a refund policy, a cancellation policy, an SLA, or a how-we-usually-" +
  "handle-X playbook). Be STRICT: a one-off event, a single decision about one " +
  "customer, or a passing mention is NOT a policy and you must return []. " +
  'Return ONLY a JSON array (no prose, no code fences) of 0 OR 1 object: ' +
  '{ "title": string (a short topic label, e.g. "Refund policy"), "statement": ' +
  "string (the rule, stated generally and durably) }. " +
  "HARD PRIVACY RULES: NEVER copy a raw body, subject line, person's name, email " +
  "address, or verbatim quote. State the rule generically, referring to people " +
  "only by role. If the summary states no durable company policy/procedure, " +
  "return []. Output JUST the JSON array.";

function buildUserMessage(derived: string): string {
  return `Summary:\n${derived}\n\nExtract a durable company policy/procedure as a JSON array (0 or 1):`;
}

const ExtractedProcedureSchema = z.object({
  title: z.string().min(1),
  statement: z.string().min(1),
});

// At most ONE record (conservative: one passage states at most one policy).
const ExtractedProcedureArraySchema = z.array(ExtractedProcedureSchema).max(1);

/**
 * Parse the model's procedure-extraction output. Tolerant of a leading/trailing
 * code fence or surrounding prose: extracts the first top-level JSON array, then
 * zod-validates. Returns [] (not an error) on no-procedure / unparseable junk, so
 * one noisy thread never aborts ingest.
 */
export function parseExtractedProcedures(finalText: string): ExtractedProcedure[] {
  const text = finalText.trim();
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const validated = ExtractedProcedureArraySchema.safeParse(parsed);
  if (!validated.success) return [];
  return validated.data;
}

/**
 * Stable, deterministic, content-derived procedureKey (mirrors deriveFactKey).
 * Keyed on a SHORT hash of the (lowercased, trimmed) TITLE only, namespaced by
 * the connector, so two threads that state the SAME policy topic ("Refund policy")
 * collide on the SAME key and supersede one another (a re-derivation of the same
 * topic updates the same procedure, it does not mint a parallel one). Keyed on
 * the topic (title), NOT the source thread externalId, because a policy is a
 * COMPANY-LEVEL fact whose authoritative version should not fork per source
 * thread. No-PII: it is a hash of derived title text, never a name/address.
 */
export function deriveProcedureKey(title: string, connectorId = "gmail"): string {
  const normalized = title.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(36);
  return `${connectorId}:policy:${suffix}`;
}

/**
 * Extract 0 or 1 ProcedureToPersist from a derived record. Runs the deterministic
 * pre-gate first (no LLM spend on a non-policy passage); only on a pass does it
 * call the LLM classify+extract, then stripEmails-guards the title/statement.
 * Returns [] when nothing durable is a policy (the common case). A dispatch
 * failure is logged via onWarn and yields [] (one bad thread never aborts ingest).
 */
export async function extractProcedures(args: {
  workspaceId: string;
  record: Pick<LakeRecord, "derived" | "breadcrumb" | "occurredAt" | "connectorId">;
  dispatch: IngestDispatch;
  validFrom: Date;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): Promise<ProcedureToPersist[]> {
  // Gate 1 (deterministic, conservative): skip the LLM entirely for a passage
  // that does not read like a standing rule.
  if (!isProcedurePassage(args.record.derived)) return [];

  // Gate 2 (LLM classify+extract): only spent when the pre-gate passed.
  const llm: AppResult<{ finalText: string }> = await args.dispatch({
    workspaceId: args.workspaceId,
    system: PROCEDURAL_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserMessage(args.record.derived) }],
    kind: "synthesis",
    maxTokens: args.maxTokens ?? 384,
  });
  if (!llm.ok) {
    args.onWarn?.(
      `procedural extraction failed for ${args.record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
    );
    return [];
  }

  const procedures = parseExtractedProcedures(llm.data.finalText);
  const out: ProcedureToPersist[] = [];
  for (const p of procedures) {
    // stripEmails-guard the derived title + statement before they can be durable.
    const title = stripEmails(p.title).trim();
    const statement = stripEmails(p.statement).trim();
    if (title.length === 0 || statement.length === 0) continue;
    out.push({
      title,
      statement,
      procedureKey: deriveProcedureKey(title, args.record.connectorId),
      breadcrumb: args.record.breadcrumb,
      validFrom: args.record.occurredAt ?? args.validFrom,
    });
  }
  return out;
}
