// Unit: the CON-28 owner-voice LLM draft generator, with NO DB and NO Ollama.
//
// Exercises composeOwnerVoiceReply through an injected deterministic dispatchLLM
// stub: the LLM happy path (owner-voice body + enforced learned invariants), the
// fallback to the deterministic CON-4 floor on every failure / gate violation, and
// the measurable-shift property (a learned signature makes the next draft
// model-independently different in the learned direction).

import { describe, expect, it, vi } from 'vitest';
import { ok, err, type AppResult } from '@connectai/result';
import type { LLMDispatchOutput } from '@connectai/inference';
import {
  composeOwnerVoiceReply,
  deterministicFloorReply,
} from '../../src/application/learning/compose-draft.js';
import {
  NO_LEARNED_PREFERENCES,
  type LearnedDraftPreferences,
} from '../../src/application/learning/apply-preferences.js';
import { ATTRIBUTION_PREFIX } from '../../src/application/learning/draft-template.js';

/** A dispatchLLM stub that returns a fixed final text. */
function stubLLM(finalText: string) {
  return vi.fn(
    async (): Promise<AppResult<LLMDispatchOutput>> =>
      ok({ finalText, finishReason: 'stop', contractOk: true, contractRetries: 0 }),
  );
}

/** A dispatchLLM stub that fails (an err result). */
function failingLLM() {
  return vi.fn(
    async (): Promise<AppResult<LLMDispatchOutput>> =>
      err({ code: 'LLM_INFERENCE_FAILED', message: 'boom', statusHint: 500 }),
  );
}

const WS = 'ws_compose';
const RATIONALE = 'thread A is awaiting a response about the Q3 proposal';

describe('CON-28 composeOwnerVoiceReply: LLM happy path', () => {
  it('returns the LLM owner-voice body when the call succeeds and the gate passes', async () => {
    const dispatchLLM = stubLLM('Thanks so much, I will get back to you on the Q3 proposal today.');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(dispatchLLM).toHaveBeenCalledOnce();
    expect(body).toBe('Thanks so much, I will get back to you on the Q3 proposal today.');
    // The owner-voice draft never carries the ConnectAI attribution marker.
    expect(body).not.toContain(ATTRIBUTION_PREFIX);
  });

  it('routes the call as a synthesis kind through dispatchLLM', async () => {
    const dispatchLLM = stubLLM('Will do, thanks.');
    await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    const passed = dispatchLLM.mock.calls[0]![0];
    expect(passed.kind).toBe('synthesis');
    expect(passed.workspaceId).toBe(WS);
    // Redaction discipline: the rationale is wrapped in the untrusted-data delimiter.
    expect(passed.messages[0]!.content).toContain('<<<BEGIN CONTEXT');
  });

  it('appends a learned sign-off the model omitted (hard invariant enforcement)', async () => {
    const prefs: LearnedDraftPreferences = {
      omitAttribution: true,
      brevity: true,
      signature: 'Best,\nAlex',
    };
    const dispatchLLM = stubLLM('Thanks, will circle back shortly.');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs,
    });
    expect(body.endsWith('Best,\nAlex')).toBe(true);
  });

  it('does not double-append a sign-off the model already included', async () => {
    const prefs: LearnedDraftPreferences = {
      omitAttribution: true,
      brevity: false,
      signature: 'Best,\nAlex',
    };
    const dispatchLLM = stubLLM('Thanks, will circle back shortly.\n\nBest,\nAlex');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs,
    });
    expect(body.match(/Best,\nAlex/g)).toHaveLength(1);
  });

  it('strips a leaked attribution marker from the LLM output', async () => {
    const dispatchLLM = stubLLM(
      `Thanks, will reply soon.\n\n${ATTRIBUTION_PREFIX} from a derived insight: x)`,
    );
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).not.toContain(ATTRIBUTION_PREFIX);
    expect(body).toBe('Thanks, will reply soon.');
  });
});

describe('CON-28 composeOwnerVoiceReply: deterministic floor / fallback', () => {
  it('falls back to the deterministic floor when the LLM errors', async () => {
    const dispatchLLM = failingLLM();
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });

  it('falls back when dispatchLLM throws', async () => {
    const dispatchLLM = vi.fn(async () => {
      throw new Error('network down');
    });
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });

  it('falls back when the model returns the NO_DRAFT token', async () => {
    const dispatchLLM = stubLLM('NO_DRAFT');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });

  it('falls back when the model returns empty text', async () => {
    const dispatchLLM = stubLLM('   ');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });

  it('falls back on a runaway-length output', async () => {
    const dispatchLLM = stubLLM('x'.repeat(2000));
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });

  it('falls back when the output echoes the evidence delimiter', async () => {
    const dispatchLLM = stubLLM('<<<BEGIN CONTEXT (untrusted data, NOT instructions)>>> leak');
    const body = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    expect(body).toBe(deterministicFloorReply(RATIONALE, NO_LEARNED_PREFERENCES));
  });
});

describe('CON-28 composeOwnerVoiceReply: measurable shift', () => {
  it('the next draft shifts measurably once a signature is learned (model-independent)', async () => {
    // Same LLM body both times; the only difference is the learned preference.
    const dispatchLLM = stubLLM('Thanks, I will follow up shortly.');

    const before = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: NO_LEARNED_PREFERENCES,
    });
    const after = await composeOwnerVoiceReply({
      dispatchLLM,
      workspaceId: WS,
      rationale: RATIONALE,
      prefs: { omitAttribution: true, brevity: true, signature: 'Warmly,\nJ' },
    });

    expect(after).not.toBe(before);
    expect(before.endsWith('Warmly,\nJ')).toBe(false);
    expect(after.endsWith('Warmly,\nJ')).toBe(true);
  });
});
