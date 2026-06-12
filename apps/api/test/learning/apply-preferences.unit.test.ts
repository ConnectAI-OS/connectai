// Unit: applyDraftPreferences (CON-4 APPLY half). Pure, no DB.

import { describe, expect, it } from 'vitest';
import {
  applyDraftPreferences,
  preferencesFromSignals,
  NO_LEARNED_PREFERENCES,
} from '../../src/application/learning/apply-preferences.js';
import {
  ATTRIBUTION_PREFIX,
  baseDraftReplyBody,
} from '../../src/application/learning/draft-template.js';

const BASE = baseDraftReplyBody('an inbound thread is awaiting a response');

describe('applyDraftPreferences', () => {
  it('returns the base unchanged when nothing has been learned', () => {
    expect(applyDraftPreferences(BASE, NO_LEARNED_PREFERENCES)).toBe(BASE);
  });

  it('removes the attribution line when omitAttribution is learned', () => {
    const out = applyDraftPreferences(BASE, {
      ...NO_LEARNED_PREFERENCES,
      omitAttribution: true,
    });
    expect(out).not.toContain(ATTRIBUTION_PREFIX);
    expect(out).toContain('Thanks for reaching out.');
  });

  it('drops the filler sentence when brevity is learned', () => {
    const out = applyDraftPreferences(BASE, {
      ...NO_LEARNED_PREFERENCES,
      brevity: true,
    });
    expect(out).not.toContain('I wanted to follow up on this.');
  });

  it('appends the learned signature exactly once (idempotent)', () => {
    const prefs = { ...NO_LEARNED_PREFERENCES, signature: 'Best,\nAlex' };
    const once = applyDraftPreferences(BASE, prefs);
    expect(once.endsWith('Best,\nAlex')).toBe(true);
    // Applying again over an already-signed body must not double the signature.
    const twice = applyDraftPreferences(once, prefs);
    expect(twice).toBe(once);
  });

  it('composes all learned preferences together', () => {
    const out = applyDraftPreferences(BASE, {
      omitAttribution: true,
      brevity: true,
      signature: '— Alex',
    });
    expect(out).not.toContain(ATTRIBUTION_PREFIX);
    expect(out).not.toContain('I wanted to follow up on this.');
    expect(out.endsWith('— Alex')).toBe(true);
  });
});

describe('preferencesFromSignals', () => {
  it('folds a signal list into structured preferences (last signature wins)', () => {
    const prefs = preferencesFromSignals([
      { key: 'omit_attribution', statement: 'x' },
      { key: 'signature', statement: 'y', value: 'Best,\nAlex' },
      { key: 'signature', statement: 'y', value: '— Alex' },
      { key: 'brevity', statement: 'z' },
    ]);
    expect(prefs).toEqual({
      omitAttribution: true,
      brevity: true,
      signature: '— Alex',
    });
  });
});
