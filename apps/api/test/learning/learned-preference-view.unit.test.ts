import { describe, it, expect } from 'vitest';

import {
  activePreferenceKeys,
  projectLearnedPreferenceCards,
  PREFERENCE_LABELS,
  type LearnedPreferenceFactRow,
  type LearningSignalRow,
} from '../../src/application/learning/learned-preference-view.js';
import { NO_LEARNED_PREFERENCES } from '../../src/application/learning/apply-preferences.js';

const PREFIX = 'draft_pref:email_reply:';

function fact(key: string, over: Partial<LearnedPreferenceFactRow> = {}): LearnedPreferenceFactRow {
  return {
    factKey: `${PREFIX}${key}`,
    statement: `statement for ${key}`,
    validFrom: new Date('2026-06-01T00:00:00.000Z'),
    breadcrumb: { source: 'edit_learning' },
    ...over,
  };
}

describe('activePreferenceKeys', () => {
  it('is empty when nothing is learned (draft is the base, no chip)', () => {
    expect(activePreferenceKeys(NO_LEARNED_PREFERENCES)).toEqual([]);
  });

  it('returns the active keys in stable display order', () => {
    expect(
      activePreferenceKeys({ omitAttribution: true, brevity: true, signature: 'Best,\nAlex' }),
    ).toEqual(['omit_attribution', 'brevity', 'signature']);
  });

  it('reflects only the learned subset', () => {
    expect(
      activePreferenceKeys({ omitAttribution: false, brevity: true, signature: null }),
    ).toEqual(['brevity']);
  });
});

describe('projectLearnedPreferenceCards', () => {
  it('returns an empty view when nothing is learned', () => {
    expect(projectLearnedPreferenceCards([], null)).toEqual({ preferences: [], lastEdit: null });
  });

  it('projects one card per learned preference, labelled and in order', () => {
    const view = projectLearnedPreferenceCards(
      [fact('brevity'), fact('omit_attribution')],
      null,
    );
    expect(view.preferences.map((p) => p.key)).toEqual(['omit_attribution', 'brevity']);
    expect(view.preferences[0]!.label).toBe(PREFERENCE_LABELS.omit_attribution);
    expect(view.preferences[0]!.learnedAt).toBe('2026-06-01T00:00:00.000Z');
  });

  it('reads the signature value off the breadcrumb', () => {
    const view = projectLearnedPreferenceCards(
      [fact('signature', { breadcrumb: { source: 'edit_learning', value: 'Best,\nAlex' } })],
      null,
    );
    expect(view.preferences[0]!.value).toBe('Best,\nAlex');
  });

  it('ignores facts with an unknown key (forward compatible)', () => {
    const view = projectLearnedPreferenceCards([fact('some_future_key')], null);
    expect(view.preferences).toEqual([]);
  });

  it('keeps the most recent open fact per key (query orders desc)', () => {
    const view = projectLearnedPreferenceCards(
      [
        fact('brevity', { statement: 'newer', validFrom: new Date('2026-06-05T00:00:00.000Z') }),
        fact('brevity', { statement: 'older', validFrom: new Date('2026-06-01T00:00:00.000Z') }),
      ],
      null,
    );
    expect(view.preferences).toHaveLength(1);
    expect(view.preferences[0]!.statement).toBe('newer');
  });

  it('summarizes the last learned edit as shorter when the edit cut length', () => {
    const signal: LearningSignalRow = {
      createdAt: new Date('2026-06-10T12:00:00.000Z'),
      editDiff: { signals: [{ key: 'brevity' }], baseLength: 200, editedLength: 90 },
    };
    const view = projectLearnedPreferenceCards([fact('brevity')], signal);
    expect(view.lastEdit).toEqual({
      learnedAt: '2026-06-10T12:00:00.000Z',
      shorter: true,
      baseLength: 200,
      editedLength: 90,
    });
  });

  it('does not claim shorter when the edit grew (e.g. only a sign-off added)', () => {
    const signal: LearningSignalRow = {
      createdAt: new Date('2026-06-10T12:00:00.000Z'),
      editDiff: { signals: [{ key: 'signature' }], baseLength: 90, editedLength: 120 },
    };
    const view = projectLearnedPreferenceCards([fact('signature')], signal);
    expect(view.lastEdit!.shorter).toBe(false);
  });
});
