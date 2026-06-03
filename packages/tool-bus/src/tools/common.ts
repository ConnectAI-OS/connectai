// Shared helpers for the MVP-0 tool surface.
//
// The query-tool BODIES are thin/stub in F6: the real retrieval (hybrid RRF
// search, bi-temporal chain readers) is the brain MVP's work, not F6. F6
// ships the real zod schemas + dispatch wiring + audit classifiers +
// persistence redactors; the body returns a typed NOT_YET_IMPLEMENTED
// placeholder so the no-bypass + ledger + redaction invariants are exercised
// end to end.

import { err } from "@connectai/result";
import type { ToolExecuteFn } from "../registry.js";

export const QUERY_NOT_YET_IMPLEMENTED = "QUERY_NOT_YET_IMPLEMENTED";
export const ACTION_PROPOSE_NOT_YET_IMPLEMENTED =
  "ACTION_PROPOSE_NOT_YET_IMPLEMENTED";

/**
 * A thin/stub execute for a query tool. Returns a typed placeholder AppResult
 * carrying the bound workspace so the dispatch path (auth, audit, execute) is
 * fully exercised. The real retrieval primitive (filtered by `workspaceId` at
 * the index query per SR-2) lands with the brain MVP.
 */
export function stubQueryExecute(toolName: string): ToolExecuteFn {
  return async (_input, ctx) => {
    return err({
      code: QUERY_NOT_YET_IMPLEMENTED,
      message: `${toolName} schema + dispatch wiring is live; the retrieval body lands with the brain MVP`,
      statusHint: 501,
      details: { toolName, workspaceId: ctx.workspaceId },
    });
  };
}

/**
 * A thin/stub execute for a write ACTION's propose phase. In F6 a write
 * action never reaches here on the model path (the approval gate returns
 * AWAITING_APPROVAL first). This body is the propose-phase placeholder F5/F7
 * replace with the connector act() + ledger append.
 */
export function stubActionExecute(toolName: string): ToolExecuteFn {
  return async (_input, ctx) => {
    return err({
      code: ACTION_PROPOSE_NOT_YET_IMPLEMENTED,
      message: `${toolName} propose/execute body lands with F5 (connector act) + F7 (approval + ledger)`,
      statusHint: 501,
      details: { toolName, workspaceId: ctx.workspaceId },
    });
  };
}
