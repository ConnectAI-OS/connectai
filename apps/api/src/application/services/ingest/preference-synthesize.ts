// Preference mining (T6, ED-10). The missing populate path for the owner's
// durable COMMUNICATION / WORKING preferences as PROPOSED BrainFacts (kind
// PREFERENCE). During ingest, when a derived passage states a standing owner
// preference about how to communicate or operate ("keep replies short and
// direct", "always cc the owner on anything over $500", "the owner signs off as
// 'Best'", "respond to investors within a day"), this derives 0..2 atomic,
// DERIVED, no-PII preference statements written status:PROPOSED. This is the
// symmetric build to procedural-synthesize.ts (policy mining -> ProceduralRecord
// PROPOSED): preference mining -> BrainFact kind=PREFERENCE PROPOSED. It feeds T4
// (voice-conditioned reply drafting), which conditions a drafted reply on the
// owner's learned voice/preferences.
//
// SR-5 / ED-10 (binding): a freshly-mined preference is NEVER authoritative. It is
// written status:PROPOSED and is reversible/versioned via the same bi-temporal
// supersession the brain already uses. query_facts reads only status=APPROVED, so
// an agent (and T4's reliance path) never silently treats a mined preference as
// confirmed; the owner approves it first. persistFact additionally DEFERS a
// PROPOSED re-mine against an owner-APPROVED version of the same key, so mining can
// never demote a preference the owner already confirmed (fact-supersession.ts).
//
// CONSERVATIVE CLASSIFIER (load-bearing, "under-derive over spam"): a two-gate
// design mirroring the procedural extractor.
//   1. a deterministic keyword PRE-GATE (isPreferencePassage) over the derived
//      text: the passage must carry a PREFERENCE / STANDING-DIRECTIVE cue word
//      ("prefer", "always", "from now on", "keep it", "going forward", ...). An
//      ordinary transactional email does NOT pass, so the common case spends no
//      LLM and writes no fact.
//   2. only if the pre-gate passes do we spend an LLM classify+extract call. The
//      model is told to return [] unless the passage states a DURABLE owner
//      preference, and to return at most 2. The model output is stripEmails-guarded.
//
// PRIVACY (.claude/rules/database.md section 2): the ONLY input is the connector's
// already-derived `derived` summary (raw bodies/subjects/names were
// synthesize-and-discarded at the read boundary). The system prompt forbids the
// model from echoing any name/address/subject/raw quote, and every emitted
// topic/statement is stripEmails-guarded before it can become durable. Each
// preference fact carries the source breadcrumb so an agent can re-fetch live.
//
// No em dashes (CLAUDE.md).

import { z } from "zod";
import type { AppResult } from "@connectai/result";
import type { LakeRecord } from "@connectai/connectors-core";
import { stripEmails } from "./gmail-synthesize.js";
import type { IngestDispatch } from "./ingest-gmail.js";

/** An extracted owner preference: a short topic label + a DERIVED statement + confidence (no PII). */
export interface ExtractedPreference {
  readonly topic: string;
  readonly statement: string;
  readonly confidence: number;
}

/** A preference ready to persist: the extracted preference + a stable key + breadcrumb + event time. */
export interface PreferenceToPersist extends ExtractedPreference {
  /** Stable, content-derived, no-PII key (derivePreferenceKey), topic-scoped so a re-mine supersedes. */
  readonly preferenceKey: string;
  readonly breadcrumb: LakeRecord["breadcrumb"];
  readonly occurredAt: Date | null;
}

// PREFERENCE / STANDING-DIRECTIVE cue words: the passage expresses a durable
// inclination or a standing instruction about how to communicate or operate, not
// a one-off action. The list is intentionally about preference/voice/working
// style (distinct from the procedural extractor's policy/refund/SLA cues), so the
// two miners do not fire on the same passage by accident.
const PREFERENCE_CUES = [
  "prefer",
  "prefers",
  "preferred",
  "preference",
  "rather",
  "i like",
  "we like",
  "i'd like",
  "we'd like",
  "always",
  "never",
  "from now on",
  "going forward",
  "in the future",
  "in future",
  "keep it",
  "keep them",
  "make sure to",
  "please use",
  "please keep",
  "please don't",
  "please do not",
  "no need to",
  "avoid",
  "stick to",
  "as a rule",
  "default to",
  "by default",
  "loop me in",
  "cc me",
  "copy me",
  "sign off",
  "tone",
  "concise",
  "brief",
  "short and",
  "keep replies",
  "respond within",
  "reply within",
];

/**
 * The deterministic pre-gate. A derived passage looks like a standing owner
 * preference when it contains a preference / standing-directive cue word. Cheap,
 * conservative, and runs BEFORE any LLM spend. Returns false for the common
 * transactional email, so most ingest derives no preference. The LLM second gate
 * stops a passage that merely contains a cue word (but states no durable
 * preference) from minting a fact.
 */
export function isPreferencePassage(derived: string): boolean {
  const text = derived.toLowerCase();
  return PREFERENCE_CUES.some((c) => text.includes(c));
}

// The classifier+extractor system prompt. It is told to be CONSERVATIVE: return
// [] unless the passage states a DURABLE owner preference about how to communicate
// or operate (a voice/tone/format/channel/timing preference, or a standing
// working inclination). It returns at most TWO records and must never echo a
// name/address/subject/raw quote.
export const PREFERENCE_SYSTEM_PROMPT =
  "You extract the business OWNER's durable PREFERENCES from a DERIVED summary, if " +
  "and only if the summary states a standing preference about HOW the owner wants " +
  "to communicate or operate (for example a tone/voice preference, a reply-length " +
  "or formatting preference, a channel or timing preference, a sign-off style, or a " +
  "standing working inclination such as wanting to be looped in on certain things). " +
  "Be STRICT: a one-off request, a single transactional message, a factual update, " +
  "or a policy/SLA about customers is NOT an owner preference and you must return []. " +
  'Return ONLY a JSON array (no prose, no code fences) of 0, 1, or 2 objects: ' +
  '{ "topic": string (a short stable label, e.g. "Reply length" or "Sign-off"), ' +
  '"statement": string (the preference, stated generally and durably, in the third ' +
  'person about "the owner"), "confidence": number between 0 and 1 }. ' +
  "HARD PRIVACY RULES: NEVER copy a raw body, subject line, person's name, email " +
  "address, or verbatim quote. State the preference generically, referring to people " +
  "only by role. If the summary states no durable owner preference, return []. " +
  "Output JUST the JSON array.";

function buildUserMessage(derived: string): string {
  return `Summary:\n${derived}\n\nExtract the owner's durable preferences as a JSON array (0 to 2):`;
}

const ExtractedPreferenceSchema = z.object({
  topic: z.string().min(1),
  statement: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

// At most TWO records (conservative: a single passage rarely states more than two
// durable preferences, and capping keeps a noisy thread from spamming the brain).
const ExtractedPreferenceArraySchema = z.array(ExtractedPreferenceSchema).max(2);

/**
 * Parse the model's preference-extraction output. Tolerant of a leading/trailing
 * code fence or surrounding prose: extracts the first top-level JSON array, then
 * zod-validates. Returns [] (not an error) on no-preference / unparseable junk, so
 * one noisy thread never aborts ingest (and a stub returning a non-array string is
 * a safe no-op).
 */
export function parseExtractedPreferences(finalText: string): ExtractedPreference[] {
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
  const validated = ExtractedPreferenceArraySchema.safeParse(parsed);
  if (!validated.success) return [];
  return validated.data;
}

/**
 * Stable, deterministic, content-derived preferenceKey (mirrors deriveProcedureKey).
 * Keyed on a SHORT hash of the (lowercased, trimmed) TOPIC only, namespaced by the
 * connector, so two threads that state the SAME preference topic ("Reply length")
 * collide on the SAME key and supersede one another (a re-mine of the same topic
 * updates the same preference, it does not mint a parallel one). Keyed on the topic,
 * NOT the source thread externalId, because an owner preference is an
 * OWNER-LEVEL fact whose version should not fork per source thread. No-PII: a hash
 * of derived topic text, never a name/address.
 */
export function derivePreferenceKey(topic: string, connectorId = "gmail"): string {
  const normalized = topic.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(36);
  return `${connectorId}:preference:${suffix}`;
}

/**
 * Extract 0..2 PreferenceToPersist from a derived record. Runs the deterministic
 * pre-gate first (no LLM spend on a non-preference passage); only on a pass does it
 * call the LLM classify+extract, then stripEmails-guards the topic/statement.
 * Returns [] when nothing durable is an owner preference (the common case). A
 * dispatch failure is logged via onWarn and yields [] (one bad thread never aborts
 * ingest).
 */
export async function extractPreferences(args: {
  workspaceId: string;
  record: Pick<LakeRecord, "derived" | "breadcrumb" | "occurredAt" | "connectorId">;
  dispatch: IngestDispatch;
  validFrom: Date;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): Promise<PreferenceToPersist[]> {
  // Gate 1 (deterministic, conservative): skip the LLM entirely for a passage that
  // does not carry a preference / standing-directive cue.
  if (!isPreferencePassage(args.record.derived)) return [];

  // Gate 2 (LLM classify+extract): only spent when the pre-gate passed.
  const llm: AppResult<{ finalText: string }> = await args.dispatch({
    workspaceId: args.workspaceId,
    system: PREFERENCE_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserMessage(args.record.derived) }],
    kind: "synthesis",
    maxTokens: args.maxTokens ?? 384,
  });
  if (!llm.ok) {
    args.onWarn?.(
      `preference extraction failed for ${args.record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
    );
    return [];
  }

  const preferences = parseExtractedPreferences(llm.data.finalText);
  const out: PreferenceToPersist[] = [];
  for (const p of preferences) {
    // stripEmails-guard the derived topic + statement before they can be durable.
    const topic = stripEmails(p.topic).trim();
    const statement = stripEmails(p.statement).trim();
    if (topic.length === 0 || statement.length === 0) continue;
    out.push({
      topic,
      statement,
      confidence: p.confidence,
      preferenceKey: derivePreferenceKey(topic, args.record.connectorId),
      breadcrumb: args.record.breadcrumb,
      occurredAt: args.record.occurredAt ?? args.validFrom,
    });
  }
  return out;
}
