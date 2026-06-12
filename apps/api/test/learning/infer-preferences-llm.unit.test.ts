// Unit: the CON-28 LLM-based preference inference, with NO DB and NO Ollama.
//
// Exercises inferDraftPreferencesLLM through an injected deterministic dispatchLLM
// stub: the deterministic structural diff is the FLOOR (always included), the LLM
// only ENRICHES with keys the floor missed, the strict-JSON contract is enforced,
// the signature anti-fabrication gate holds, and every LLM failure degrades to
// exactly the deterministic floor.

import { describe, expect, it, vi } from 'vitest';
import { ok, err, type AppResult } from '@connectai/result';
import type { LLMDispatchOutput } from '@connectai/inference';
import { inferDraftPreferencesLLM } from '../../src/application/learning/infer-preferences-llm.js';
import { inferDraftPreferences } from '../../src/application/learning/infer-preferences.js';
import { baseDraftReplyBody } from '../../src/application/learning/draft-template.js';

function stubLLM(finalText: string) {
  return vi.fn(
    async (): Promise<AppResult<LLMDispatchOutput>> =>
      ok({ finalText, finishReason: 'stop', contractOk: true, contractRetries: 0 }),
  );
}

function failingLLM() {
  return vi.fn(
    async (): Promise<AppResult<LLMDispatchOutput>> =>
      err({ code: 'LLM_INFERENCE_FAILED', message: 'boom', statusHint: 500 }),
  );
}

const WS = 'ws_infer';

describe('CON-28 inferDraftPreferencesLLM: deterministic floor', () => {
  it('always includes the deterministic structural signals (the floor)', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    // The owner drops attribution + adds a sign-off: the deterministic diff catches both.
    const editedBody = 'Thanks, will reply shortly.\n\nBest,\nAlex';
    const floor = inferDraftPreferences({ baseBody, editedBody });
    expect(floor.map((s) => s.key).sort()).toEqual(['brevity', 'omit_attribution', 'signature']);

    // The LLM returns nothing extra; the floor must still come through intact.
    const dispatchLLM = stubLLM('{"signals":[]}');
    const signals = await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    expect(signals.map((s) => s.key).sort()).toEqual(['brevity', 'omit_attribution', 'signature']);
  });

  it('returns exactly the floor when the LLM errors', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, will reply shortly.\n\nBest,\nAlex';
    const floor = inferDraftPreferences({ baseBody, editedBody });
    const signals = await inferDraftPreferencesLLM({
      dispatchLLM: failingLLM(),
      workspaceId: WS,
      baseBody,
      editedBody,
    });
    expect(signals).toEqual(floor);
  });

  it('returns exactly the floor when the LLM returns invalid JSON', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, will reply shortly.\n\nBest,\nAlex';
    const floor = inferDraftPreferences({ baseBody, editedBody });
    const signals = await inferDraftPreferencesLLM({
      dispatchLLM: stubLLM('not json at all'),
      workspaceId: WS,
      baseBody,
      editedBody,
    });
    expect(signals).toEqual(floor);
  });
});

describe('CON-28 inferDraftPreferencesLLM: LLM enrichment', () => {
  it('adds a key the deterministic floor missed (brevity above the ratio floor)', async () => {
    // A short base + a modest trim: the deterministic BREVITY ratio test does NOT
    // fire (base below the 80-char floor / not <= 60%), so brevity is NOT in the floor.
    const baseBody = 'Thanks for reaching out. I will review and get back to you shortly.';
    const editedBody = 'Thanks, will review and reply soon.';
    const floor = inferDraftPreferences({ baseBody, editedBody });
    expect(floor.map((s) => s.key)).not.toContain('brevity');

    // The LLM catches the brevity intent the heuristic missed.
    const dispatchLLM = stubLLM(
      '{"signals":[{"key":"brevity","statement":"Owner prefers short replies."}]}',
    );
    const signals = await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    expect(signals.map((s) => s.key)).toContain('brevity');
  });

  it('keeps the floor signature value (proven extraction) over an LLM duplicate key', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, will reply shortly.\n\nBest,\nAlex';
    const dispatchLLM = stubLLM(
      '{"signals":[{"key":"signature","statement":"x","value":"Best,\\nAlex"}]}',
    );
    const signals = await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    const sig = signals.filter((s) => s.key === 'signature');
    // Exactly one signature signal, carrying the deterministically-extracted value.
    expect(sig).toHaveLength(1);
    expect(sig[0]!.value).toBe('Best,\nAlex');
  });
});

describe('CON-28 inferDraftPreferencesLLM: faithfulness / anti-fabrication', () => {
  it('drops a signature whose value is NOT a literal substring of the edit', async () => {
    // A base + edit with NO sign-off, so the floor finds no signature. The LLM
    // hallucinates one that never appears in the edit: it must be rejected.
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, I will reply shortly.';
    const dispatchLLM = stubLLM(
      '{"signals":[{"key":"signature","statement":"sig","value":"Best regards,\\nThe Fabricator"}]}',
    );
    const signals = await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    expect(signals.some((s) => s.key === 'signature')).toBe(false);
  });

  it('drops an unknown key the model invents', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, I will reply shortly.';
    const dispatchLLM = stubLLM(
      '{"signals":[{"key":"use_emojis","statement":"Owner loves emojis."}]}',
    );
    const signals = await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    expect(signals.some((s) => s.key === 'use_emojis')).toBe(false);
  });

  it('passes the strict-JSON output contract through dispatchLLM validateOutput', async () => {
    const baseBody = baseDraftReplyBody('thread awaiting a response');
    const editedBody = 'Thanks, will reply shortly.\n\nBest,\nAlex';
    const dispatchLLM = stubLLM('{"signals":[]}');
    await inferDraftPreferencesLLM({ dispatchLLM, workspaceId: WS, baseBody, editedBody });
    const passed = dispatchLLM.mock.calls[0]![0];
    expect(typeof passed.validateOutput).toBe('function');
    expect(passed.validateOutput!('{"signals":[]}')).toBe(true);
    expect(passed.validateOutput!('garbage')).toBe(false);
    // Redaction discipline: both bodies are wrapped in untrusted-data delimiters.
    expect(passed.messages[0]!.content).toContain('<<<BEGIN DRAFT');
    expect(passed.messages[0]!.content).toContain('<<<BEGIN EDITED');
  });
});
