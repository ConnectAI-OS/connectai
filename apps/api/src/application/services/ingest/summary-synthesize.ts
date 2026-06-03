// Summary synthesis (M1; ERD 4.13). Produce a per-episode (thread) Summary at
// granularity EPISODE from the connector's derived summary. For MVP-0 the
// episode summary IS a condensed restatement of the derived text; an optional
// LLM-assist tightens it, but the deterministic path (the derived text itself,
// stripEmails-guarded) is the floor so a model outage never blocks the summary.
//
// PRIVACY (.claude/rules/database.md): input is already-derived text; every
// emitted summaryText is stripEmails-guarded before it can become durable. No
// raw body, name, or address is ever seen here. The Summary carries the thread
// breadcrumb so an agent can re-fetch the live original.

import { stripEmails } from "./gmail-synthesize.js";
import type { LakeRecord } from "@connectai/connectors-core";
import type { IngestDispatch } from "./ingest-gmail.js";

/** A per-episode summary ready to persist (granularity EPISODE). summaryText is no-PII. */
export interface SummaryToPersist {
  readonly summaryText: string;
  readonly breadcrumbs: LakeRecord["breadcrumb"][];
}

export const SUMMARY_SYSTEM_PROMPT =
  "You write a single CONCISE summary sentence for a company knowledge base " +
  "from a DERIVED email-thread summary. One or two plain sentences capturing " +
  "what the thread is about and its durable upshot. " +
  "HARD PRIVACY RULES: do NOT include any email address, personal name, or " +
  "verbatim quote. Refer to people only by role. Output ONLY the summary prose.";

/**
 * Synthesize a per-episode Summary. Tries an LLM tightening pass; on failure
 * (or empty result) falls back to the stripEmails-guarded derived text. Always
 * returns a usable summary (never blocks ingest).
 */
export async function synthesizeSummary(args: {
  workspaceId: string;
  record: Pick<LakeRecord, "derived" | "breadcrumb">;
  dispatch: IngestDispatch;
  maxTokens?: number;
  onWarn?: (message: string) => void;
}): Promise<SummaryToPersist> {
  const derived = stripEmails(args.record.derived).trim();
  const fallback: SummaryToPersist = {
    summaryText: derived.length > 0 ? derived : "Email thread (no durable summary derived).",
    breadcrumbs: [args.record.breadcrumb],
  };

  const llm = await args.dispatch({
    workspaceId: args.workspaceId,
    system: SUMMARY_SYSTEM_PROMPT,
    messages: [{ role: "user", content: `Thread summary:\n${derived}\n\nWrite the one-sentence episode summary:` }],
    kind: "synthesis",
    maxTokens: args.maxTokens ?? 200,
  });
  if (!llm.ok) {
    args.onWarn?.(
      `summary synth failed for ${args.record.breadcrumb.externalId}: ${llm.error.code}: ${llm.error.message}`,
    );
    return fallback;
  }
  const text = stripEmails(llm.data.finalText).trim();
  if (text.length === 0) return fallback;
  return { summaryText: text, breadcrumbs: [args.record.breadcrumb] };
}
