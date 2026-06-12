// Unit: inferDraftPreferences (CON-4 INFER half). Pure, no DB. Proves the owner's
// structural edits become the right learned preference signals.

import { describe, expect, it } from 'vitest';
import { inferDraftPreferences } from '../../src/application/learning/infer-preferences.js';
import { baseDraftReplyBody } from '../../src/application/learning/draft-template.js';

const BASE = baseDraftReplyBody('an inbound thread is awaiting a response');

describe('inferDraftPreferences', () => {
  it('returns no signals when the owner approves the draft unchanged', () => {
    expect(inferDraftPreferences({ baseBody: BASE, editedBody: BASE })).toEqual([]);
  });

  it('learns omit_attribution when the owner deletes the attribution line', () => {
    const edited =
      'Thanks for reaching out. I wanted to follow up on this. I will review and get back to you shortly.';
    const signals = inferDraftPreferences({ baseBody: BASE, editedBody: edited });
    expect(signals.map((s) => s.key)).toContain('omit_attribution');
  });

  it('learns a dash-style signature block and captures its value', () => {
    const edited = 'Thanks for reaching out. I will review and get back to you shortly.\n\n— Alex';
    const signals = inferDraftPreferences({ baseBody: BASE, editedBody: edited });
    const sig = signals.find((s) => s.key === 'signature');
    expect(sig).toBeDefined();
    expect(sig?.value).toBe('— Alex');
  });

  it('captures a multi-line sign-off block', () => {
    const edited = 'Thanks for reaching out. I will get back to you shortly.\n\nBest,\nAlex';
    const signals = inferDraftPreferences({ baseBody: BASE, editedBody: edited });
    const sig = signals.find((s) => s.key === 'signature');
    expect(sig?.value).toBe('Best,\nAlex');
  });

  it('learns brevity when the substantive edit is materially shorter', () => {
    const edited = 'Got it, will reply soon.';
    const signals = inferDraftPreferences({ baseBody: BASE, editedBody: edited });
    expect(signals.map((s) => s.key)).toContain('brevity');
  });

  it("does NOT call an added signature 'brevity' (signature excluded from length)", () => {
    // Keep the substance, only ADD a sign-off: not shorter, so no brevity signal.
    const edited = BASE + '\n\nBest,\nAlex';
    const signals = inferDraftPreferences({ baseBody: BASE, editedBody: edited });
    expect(signals.map((s) => s.key)).not.toContain('brevity');
  });

  it('learns multiple preferences from a single edit', () => {
    const edited = 'Will reply shortly.\n\nBest,\nAlex';
    const keys = inferDraftPreferences({ baseBody: BASE, editedBody: edited }).map((s) => s.key);
    expect(keys).toContain('omit_attribution');
    expect(keys).toContain('signature');
    expect(keys).toContain('brevity');
  });
});
