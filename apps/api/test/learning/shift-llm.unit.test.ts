// Eval coverage: the CON-28 headline property end-to-end through BOTH LLM seams,
// with NO DB and NO Ollama.
//
// This is the CON-4 "an edit measurably shifts the next draft" proof, now routed
// through the CON-28 LLM owner-voice drafter (composeOwnerVoiceReply) and the LLM
// preference inferrer (inferDraftPreferencesLLM), with deterministic dispatchLLM
// stubs. It asserts the property holds through the real LLM-backed pipeline:
//   1. compose the base draft for thread A (owner-voice LLM),
//   2. the owner edits it (drops attribution, adds a sign-off),
//   3. INFER the preference signals from that edit (LLM, deterministic floor),
//   4. project the signals into learned preferences (the commit projection),
//   5. compose the draft for a DIFFERENT thread B WITH the learned prefs,
// and asserts B's personalized draft is measurably different in the learned
// direction from what B would have been without learning. The shift is
// model-independent: the learned sign-off is enforced post-generation, so even a
// fixed-output stub demonstrates the property.

import { describe, expect, it, vi } from 'vitest';
import { ok, type AppResult } from '@connectai/result';
import type { LLMDispatchOutput } from '@connectai/inference';
import { composeOwnerVoiceReply } from '../../src/application/learning/compose-draft.js';
import { inferDraftPreferencesLLM } from '../../src/application/learning/infer-preferences-llm.js';
import {
  preferencesFromSignals,
  NO_LEARNED_PREFERENCES,
} from '../../src/application/learning/apply-preferences.js';

/** A dispatchLLM stub that returns a fixed final text (a model-independent draft). */
function stubLLM(finalText: string) {
  return vi.fn(
    async (): Promise<AppResult<LLMDispatchOutput>> =>
      ok({ finalText, finishReason: 'stop', contractOk: true, contractRetries: 0 }),
  );
}

const WS = 'ws_shift_llm';

describe('CON-28 edit -> LLM infer -> next LLM draft shifts (end-to-end through both seams)', () => {
  it('the next owner-voice draft is measurably different in the learned direction', async () => {
    // The drafter LLM returns the same neutral body regardless of thread, so any
    // observable shift comes solely from the LEARNED preference, not the stub.
    const draftLLM = stubLLM('Thanks for reaching out, I will follow up shortly.');

    // 1. First unanswered email: ConnectAI composes the base owner-voice draft.
    const draftA = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread A is awaiting a response',
      prefs: NO_LEARNED_PREFERENCES,
    });

    // 2. The owner rewrites it: drops attribution, adds their personal sign-off.
    const editedA = 'Thanks for reaching out, I will get back to you shortly.\n\nBest,\nAlex';

    // 3. INFER the preferences from the edit. The inferrer LLM faithfully reports
    //    the omitted attribution and the verbatim sign-off (value IS in the edit).
    const inferLLM = stubLLM(
      '{"signals":[' +
        '{"key":"omit_attribution","statement":"Owner drops the attribution line."},' +
        '{"key":"signature","statement":"Owner signs off personally.","value":"Best,\\nAlex"}' +
        ']}',
    );
    const signals = await inferDraftPreferencesLLM({
      dispatchLLM: inferLLM,
      workspaceId: WS,
      baseBody: draftA,
      editedBody: editedA,
    });

    // 4. Project to learned preferences (the commit projection).
    const learned = preferencesFromSignals(signals);
    expect(learned.signature).toBe('Best,\nAlex');

    // 5. A DIFFERENT unanswered email arrives; compose WITHOUT vs WITH learning.
    const draftB_unlearned = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread B is awaiting a response',
      prefs: NO_LEARNED_PREFERENCES,
    });
    const draftB_personalized = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread B is awaiting a response',
      prefs: learned,
    });

    // The shift is real and in exactly the learned direction.
    expect(draftB_personalized).not.toBe(draftB_unlearned);
    expect(draftB_unlearned.endsWith('Best,\nAlex')).toBe(false);
    expect(draftB_personalized.endsWith('Best,\nAlex')).toBe(true);
  });

  it('learns nothing from an unedited approval (no spurious shift)', async () => {
    const draftLLM = stubLLM('Thanks for reaching out, I will follow up shortly.');
    const draftA = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread A is awaiting a response',
      prefs: NO_LEARNED_PREFERENCES,
    });

    // The owner approves without editing: the inferrer (floor + empty LLM) yields
    // no signals, so nothing is learned and the next draft does not shift.
    const inferLLM = stubLLM('{"signals":[]}');
    const signals = await inferDraftPreferencesLLM({
      dispatchLLM: inferLLM,
      workspaceId: WS,
      baseBody: draftA,
      editedBody: draftA,
    });
    expect(signals).toHaveLength(0);

    const learned = preferencesFromSignals(signals);
    const draftB_unlearned = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread B is awaiting a response',
      prefs: NO_LEARNED_PREFERENCES,
    });
    const draftB_personalized = await composeOwnerVoiceReply({
      dispatchLLM: draftLLM,
      workspaceId: WS,
      rationale: 'thread B is awaiting a response',
      prefs: learned,
    });
    expect(draftB_personalized).toBe(draftB_unlearned);
  });
});
