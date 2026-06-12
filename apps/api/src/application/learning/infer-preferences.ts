// inferDraftPreferences (CON-4, MVP-1): the INFER half of the learning loop.
//
// Given the ConnectAI-composed base body and the owner's EDITED body, return the
// durable preference signals the edit demonstrates. This is the deterministic
// MVP-1 slice: structural, explainable edits (attribution removal, consistent
// shortening, an added sign-off) become learned preferences. An LLM-based voice /
// tone inference is the enrichment fast-follow (tracked as a child of CON-4), not
// this thin proof.
//
// PURE. No DB, no IO, no LLM. Deterministic in (baseBody, editedBody).
//
// PRIVACY (database.md, BINDING): both inputs are DERIVED text. The base is the
// ConnectAI template; the edited body is the owner's OWN authored derived reply.
// The signals carry derived statements and, for a signature, the owner's own
// sign-off block (a derived identity label, allowed). NO third-party raw provider
// body is read or emitted here.

import { ATTRIBUTION_PREFIX } from './draft-template.js';

export type DraftPreferenceKey = 'omit_attribution' | 'brevity' | 'signature';

export interface DraftPreferenceSignal {
  /** The stable preference key. Maps 1:1 to a learned BrainFact factKey suffix. */
  readonly key: DraftPreferenceKey;
  /** The human-readable derived BrainFact statement (no third-party raw). */
  readonly statement: string;
  /** For "signature": the captured sign-off block to re-apply on future drafts. */
  readonly value?: string;
}

export interface InferDraftPreferencesInput {
  readonly baseBody: string;
  readonly editedBody: string;
}

/** Below this base length, a shorter edit is not treated as a brevity preference. */
const BREVITY_BASE_FLOOR = 80;
/** The edit must be this fraction of the base (or shorter) to imply brevity. */
const BREVITY_RATIO = 0.6;

/**
 * Sign-off openers. The FIRST line of a trailing signature block begins with one
 * of these (case-insensitive). Two arms: a dash-led arm ("- Alex", "— Alex"; note
 * NO trailing \b, because a dash followed by a space is not a word boundary) and a
 * word-led arm ("Best,", "Thanks", "Regards"). Conservative on purpose: a false
 * negative just fails to learn a signature (the owner re-demonstrates it), a false
 * positive would graft stray text onto every future draft. The greeting case
 * ("Thanks for reaching out...") also matches the word arm, which is why a
 * signature is only ever read from a DISTINCT trailing paragraph (see below), never
 * the body's opening line.
 */
const SIGNOFF_OPENER =
  /^(?:[—–-]+\s*\w|(?:best|thanks|thank you|cheers|regards|kind regards|warm regards|warmly|sincerely|talk soon|all the best|yours)\b)/i;

/** A signature block is short: this many characters and lines at most. */
const SIGNATURE_MAX_CHARS = 80;
const SIGNATURE_MAX_LINES = 4;

export function inferDraftPreferences(input: InferDraftPreferencesInput): DraftPreferenceSignal[] {
  const base = input.baseBody ?? '';
  const edited = input.editedBody ?? '';
  const signals: DraftPreferenceSignal[] = [];

  // 1. Attribution removal: base carried the attribution line, the edit dropped it.
  const baseHasAttribution = base.includes(ATTRIBUTION_PREFIX);
  const editedHasAttribution = edited.includes(ATTRIBUTION_PREFIX);
  if (baseHasAttribution && !editedHasAttribution) {
    signals.push({
      key: 'omit_attribution',
      statement: 'Owner removes the ConnectAI attribution line from drafted email replies.',
    });
  }

  // 2. Signature: a trailing sign-off block in the edit that the base did not have.
  const signature = extractTrailingSignature(edited);
  if (signature && !base.includes(signature)) {
    signals.push({
      key: 'signature',
      statement: 'Owner ends email replies with a personal sign-off block.',
      value: signature,
    });
  }

  // 3. Brevity: the owner's substantive edit (signature excluded) is materially
  //    shorter than the base. Excluding the signature avoids counting an ADDED
  //    sign-off as if it made the reply longer.
  const editedSubstance = signature ? edited.slice(0, edited.lastIndexOf(signature)) : edited;
  const baseLen = base.trim().length;
  const editedLen = editedSubstance.trim().length;
  if (baseLen >= BREVITY_BASE_FLOOR && editedLen <= baseLen * BREVITY_RATIO) {
    signals.push({
      key: 'brevity',
      statement: 'Owner prefers short, to-the-point email replies.',
    });
  }

  return signals;
}

/**
 * Extract a trailing signature block. A signature is the body's FINAL paragraph,
 * separated from the rest by a blank line, whose first line opens with a sign-off
 * and which is short. Requiring a distinct trailing paragraph is what keeps the
 * opening greeting ("Thanks for reaching out...") from being misread as a
 * signature: the greeting is never the final, separated, short block. Returns null
 * when no qualifying trailing block is present.
 */
function extractTrailingSignature(body: string): string | null {
  const paragraphs = body
    .replace(/\s+$/, '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  // Need a distinct trailing block: at least one body paragraph before it.
  if (paragraphs.length < 2) return null;

  const last = paragraphs[paragraphs.length - 1]!;
  const firstLine = last.split('\n')[0]!.trim();
  if (!SIGNOFF_OPENER.test(firstLine)) return null;
  if (last.length > SIGNATURE_MAX_CHARS) return null;
  if (last.split('\n').length > SIGNATURE_MAX_LINES) return null;

  return last;
}
