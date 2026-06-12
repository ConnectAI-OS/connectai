// applyDraftPreferences (CON-4, MVP-1): the APPLY half of the learning loop.
//
// Given the deterministic base reply body and the owner's LEARNED preferences,
// return the personalized body. This is the function that makes "the edit
// measurably shifts the next draft" true: with no learned preferences it returns
// the base unchanged; once the owner's edits have been learned, the next draft
// of the same type is visibly different in the learned direction.
//
// PURE. No DB, no IO, no LLM. Deterministic in (baseBody, prefs), so the shift is
// unit-testable without a stack. The DB round-trip (read learned facts ->
// structured prefs) lives in read-preferences.ts; the inference (edit -> signals)
// lives in infer-preferences.ts.

import { ATTRIBUTION_PREFIX, FILLER_SENTENCE } from './draft-template.js';
import type { DraftPreferenceSignal } from './infer-preferences.js';

/**
 * The structured, learned email-reply preferences for a workspace, projected from
 * the durable PREFERENCE BrainFacts (read-preferences.ts). Each field maps to one
 * deterministic rewrite below.
 */
export interface LearnedDraftPreferences {
  /** The owner removed the ConnectAI attribution line: stop appending it. */
  readonly omitAttribution: boolean;
  /** The owner consistently shortened the draft: drop the optional filler sentence. */
  readonly brevity: boolean;
  /** The owner's learned sign-off block (e.g. "Best,\nAlex"), or null if none learned. */
  readonly signature: string | null;
}

/** The neutral starting point: nothing learned yet, so the base is returned as-is. */
export const NO_LEARNED_PREFERENCES: LearnedDraftPreferences = {
  omitAttribution: false,
  brevity: false,
  signature: null,
};

/**
 * Apply the learned preferences to the base body. Order matters: strip the
 * attribution and filler first (shrinking the body), then append the signature
 * last so it always lands at the very end.
 */
export function applyDraftPreferences(baseBody: string, prefs: LearnedDraftPreferences): string {
  let body = baseBody;

  if (prefs.omitAttribution) {
    body = stripAttribution(body);
  }
  if (prefs.brevity) {
    body = body.replace(FILLER_SENTENCE, '');
  }
  if (prefs.signature && !body.includes(prefs.signature)) {
    body = body.replace(/\s+$/, '') + '\n\n' + prefs.signature;
  }

  return body;
}

/**
 * Fold a list of preference signals into the structured LearnedDraftPreferences.
 * The same reduction the DB read path performs over the durable PREFERENCE facts;
 * exposed as a pure function so the full INFER -> APPLY pipeline is unit-testable
 * without a stack. Later signals win (e.g. the most recently learned signature).
 */
export function preferencesFromSignals(
  signals: readonly DraftPreferenceSignal[],
): LearnedDraftPreferences {
  let omitAttribution = false;
  let brevity = false;
  let signature: string | null = null;
  for (const s of signals) {
    if (s.key === 'omit_attribution') omitAttribution = true;
    else if (s.key === 'brevity') brevity = true;
    else if (s.key === 'signature' && s.value) signature = s.value;
  }
  return { omitAttribution, brevity, signature };
}

/** Remove the attribution line (from its prefix to the end of the body). */
function stripAttribution(body: string): string {
  const idx = body.indexOf(ATTRIBUTION_PREFIX);
  if (idx === -1) return body;
  return body.slice(0, idx).replace(/\s+$/, '');
}
