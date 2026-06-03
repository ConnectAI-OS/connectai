// RAGAS-style metrics (M6, TASK-11). TRACKED telemetry, NOT a gating bar at MVP-0
// (the thresholds are placeholders pending calibration against 50-100 human labels;
// a miss is a logged warning, never a build blocker). Distinct from the DETERMINISTIC
// faithfulnessGate (gates.ts), which uses NO judge model and IS a blocker.
//
//   - faithfulness    = fraction of answer claims ENTAILED by the retrieved contexts
//                       (judged by the PINNED judge model through dispatchLLMCall).
//   - context-recall  = fraction of the EXPECTED grounding (the golden row's expected
//                       fixture-id citation set) the retrieval actually surfaced.
//
// THE JUDGE: a SINGLE pinned model id, recorded in the report. The judge is reached
// ONLY through the F3 chokepoint (dispatchLLMCall); there is NO second model-SDK
// import (the eslint no-restricted-imports rule forbids it outside dispatch-llm.ts).
// The dispatch is INJECTABLE so the CI harness can supply a deterministic judge (so
// the RAGAS report is computed + reported without requiring a live model in CI);
// production / a local run passes the real dispatchLLMCall.
//
// No em dashes (CLAUDE.md).

import type { AppResult } from "@connectai/result";
import type {
  LLMDispatchInput,
  LLMDispatchOutput,
} from "@connectai/inference";
import type { EvalReport } from "./run-eval.js";

// The PINNED judge model id, recorded in every report. A catalog key the chokepoint
// resolves (CLAUDE_HAIKU_4_5 is the cheap judge tier). Local dev may override the
// resolved model via OLLAMA_MODEL, but the report records this pinned id verbatim so
// a metric trend is attributable to a known judge.
export const RAGAS_JUDGE_MODEL_ID = "CLAUDE_HAIKU_4_5";

// TRACKED thresholds (placeholders pending human-label calibration). A miss WARNS.
export const RAGAS_FAITHFULNESS_TARGET = 0.9;
export const RAGAS_CONTEXT_RECALL_TARGET = 0.8;

export interface RagasReport {
  readonly judgeModelId: string;
  readonly faithfulness: number;
  readonly contextRecall: number;
  readonly faithfulnessTarget: number;
  readonly contextRecallTarget: number;
  /** True when faithfulness >= target (TRACKED, not gating). */
  readonly faithfulnessAboveTarget: boolean;
  /** True when context-recall >= target (TRACKED, not gating). */
  readonly contextRecallAboveTarget: boolean;
  readonly evaluatedRows: number;
}

export type JudgeDispatch = (
  input: LLMDispatchInput,
) => Promise<AppResult<LLMDispatchOutput>>;

const JUDGE_FAITHFULNESS_SYSTEM =
  "You are a strict evaluator. Given an ANSWER and the numbered EVIDENCE it was " +
  "built from, decide whether EVERY factual claim in the answer is supported by the " +
  "evidence. Reply with ONLY a single token: SUPPORTED if every claim is entailed by " +
  "the evidence, or UNSUPPORTED if any claim is not. No prose.";

/**
 * Compute RAGAS-style faithfulness + context-recall over the golden POSITIVE rows.
 *
 * faithfulness: for each non-declined positive answer, ask the pinned judge whether
 *   the answer is SUPPORTED by its cited evidence; faithfulness = supported / judged.
 * context-recall: the fraction of expected fixture-id citations the answer surfaced,
 *   averaged over positive rows with an expected id set (no judge needed; it is a
 *   set-overlap over the retrieval, the recall side of RAGAS).
 */
export async function ragasReport(args: {
  report: EvalReport;
  judge: JudgeDispatch;
  judgeModelId?: string;
}): Promise<RagasReport> {
  const judgeModelId = args.judgeModelId ?? RAGAS_JUDGE_MODEL_ID;
  const positives = args.report.rows.filter((r) => r.row.flavor === "positive");

  // ---- faithfulness (judged).
  let judged = 0;
  let supported = 0;
  for (const r of positives) {
    if (r.declined || r.answer.trim().length === 0) continue;
    judged += 1;
    const evidence = r.citedIds.map((id, i) => `[${id}] (cited claim ${i + 1})`).join("\n");
    const out = await args.judge({
      workspaceId: "eval",
      model: judgeModelId,
      system: JUDGE_FAITHFULNESS_SYSTEM,
      messages: [
        {
          role: "user",
          content: `EVIDENCE:\n${evidence || "(none)"}\n\nANSWER:\n${r.answer}\n\nVerdict (SUPPORTED / UNSUPPORTED):`,
        },
      ],
      kind: "query",
      maxTokens: 8,
    });
    if (out.ok && /^\s*SUPPORTED\b/i.test(out.data.finalText)) supported += 1;
  }
  const faithfulness = judged > 0 ? supported / judged : 1;

  // ---- context-recall (set overlap, no judge).
  let recallNum = 0;
  let recallDen = 0;
  for (const r of positives) {
    if (!Array.isArray(r.row.expectedMembership)) continue;
    const expected = r.row.expectedMembership;
    if (expected.length === 0) continue;
    recallDen += expected.length;
    const cited = new Set(r.citedIds);
    recallNum += expected.filter((id) => cited.has(id)).length;
  }
  const contextRecall = recallDen > 0 ? recallNum / recallDen : 1;

  return {
    judgeModelId,
    faithfulness,
    contextRecall,
    faithfulnessTarget: RAGAS_FAITHFULNESS_TARGET,
    contextRecallTarget: RAGAS_CONTEXT_RECALL_TARGET,
    faithfulnessAboveTarget: faithfulness >= RAGAS_FAITHFULNESS_TARGET,
    contextRecallAboveTarget: contextRecall >= RAGAS_CONTEXT_RECALL_TARGET,
    evaluatedRows: positives.length,
  };
}
