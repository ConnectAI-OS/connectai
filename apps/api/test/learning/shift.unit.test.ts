// Unit: the CON-4 headline proof at the logic core, with NO DB.
//
// "An unanswered email produces a card; the owner edits + approves; the edit
// measurably shifts the NEXT draft." This test exercises the full pure pipeline:
//   1. compose the base draft for thread A,
//   2. the owner edits it (removes attribution, adds a sign-off),
//   3. INFER the preference signals from that edit,
//   4. compose the base draft for a DIFFERENT thread B,
//   5. APPLY the learned preferences,
// and asserts the personalized draft for B is measurably different from the
// un-personalized draft B would have been WITHOUT learning, in exactly the
// learned direction. The DB round-trip is proven separately by the integration
// test; this is the deterministic, stack-free proof of the mechanism.

import { describe, expect, it } from 'vitest';
import { inferDraftPreferences } from '../../src/application/learning/infer-preferences.js';
import {
  applyDraftPreferences,
  preferencesFromSignals,
} from '../../src/application/learning/apply-preferences.js';
import {
  ATTRIBUTION_PREFIX,
  baseDraftReplyBody,
} from '../../src/application/learning/draft-template.js';

describe('CON-4 edit -> learn -> next draft shifts', () => {
  it('the next draft is measurably different in the learned direction', () => {
    // 1. First unanswered email: ConnectAI composes the base draft.
    const draftA = baseDraftReplyBody('thread A is awaiting a response');

    // 2. The owner rewrites it: drops the attribution, adds their sign-off.
    const editedA = 'Thanks for reaching out, I will get back to you shortly.\n\nBest,\nAlex';

    // 3. Learn from the edit.
    const signals = inferDraftPreferences({ baseBody: draftA, editedBody: editedA });
    const learned = preferencesFromSignals(signals);

    // 4. A DIFFERENT unanswered email arrives; ConnectAI composes its base draft.
    const draftB = baseDraftReplyBody('thread B is awaiting a response');

    // 5. Apply what we learned.
    const personalizedB = applyDraftPreferences(draftB, learned);

    // The shift is real: without learning the next draft WOULD be draftB.
    expect(personalizedB).not.toBe(draftB);
    // ... and it shifted in exactly the directions the owner demonstrated:
    expect(draftB).toContain(ATTRIBUTION_PREFIX); // the un-personalized draft had it
    expect(personalizedB).not.toContain(ATTRIBUTION_PREFIX); // the learned one dropped it
    expect(personalizedB.endsWith('Best,\nAlex')).toBe(true); // and adopted the sign-off
  });

  it('learns nothing from an unedited approval (no spurious shift)', () => {
    const draftA = baseDraftReplyBody('thread A is awaiting a response');
    const learned = preferencesFromSignals(
      inferDraftPreferences({ baseBody: draftA, editedBody: draftA }),
    );
    const draftB = baseDraftReplyBody('thread B is awaiting a response');
    expect(applyDraftPreferences(draftB, learned)).toBe(draftB);
  });
});
