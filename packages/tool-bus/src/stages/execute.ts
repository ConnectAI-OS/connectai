// withToolExecution: innermost stage of the dispatch pipeline.
//
// Lifted from predecessor's dispatch/tool-execute.ts, re-keyed. Resolves the
// registry `execute` body and runs it with the connectai ToolExecuteContext
// (runCtx, workspaceId, proposedActionId, toolCallId,
// approvedByProposedActionId, abortSignal). A registered tool with no body
// surfaces TOOL_NOT_YET_IMPLEMENTED; a body that throws surfaces
// TOOL_EXECUTION_THREW (distinct from a structured AppError the body
// returned).

import { err, type AppResult } from "@connectai/result";
import { getInternalToolMetadata } from "../registry.js";
import type { ToolHandler } from "../pipeline.js";

export const RUNTIME_ERROR_TOOL_NOT_YET_IMPLEMENTED =
  "TOOL_NOT_YET_IMPLEMENTED";
export const RUNTIME_ERROR_TOOL_EXECUTION_THREW = "TOOL_EXECUTION_THREW";

export const withToolExecution: ToolHandler = async (envelope) => {
  // Internal getter: this stage needs the callable `execute` body. The public
  // getToolMetadata returns a non-callable ToolView (no-bypass boundary, tb-0).
  const meta = getInternalToolMetadata(envelope.toolName);
  if (!meta) {
    return err({
      code: "TOOL_NOT_REGISTERED",
      message: `tool ${envelope.toolName} not found`,
      statusHint: 500,
    }) as AppResult<unknown>;
  }

  if (!meta.execute) {
    return err({
      code: RUNTIME_ERROR_TOOL_NOT_YET_IMPLEMENTED,
      message: `${meta.name} is registered but does not yet expose an execute body`,
      statusHint: 501,
    }) as AppResult<unknown>;
  }

  try {
    return await meta.execute(envelope.input, {
      runCtx: envelope.runCtx,
      workspaceId: envelope.workspaceId,
      proposedActionId: envelope.proposedActionId,
      toolCallId: envelope.toolCallId,
      approvedByProposedActionId: envelope.extras.approvedByProposedActionId,
      abortSignal: envelope.abortSignal,
    });
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_TOOL_EXECUTION_THREW,
      message: `${meta.name} execute body threw: ${
        e instanceof Error ? e.message : String(e)
      }`,
      statusHint: 500,
    }) as AppResult<unknown>;
  }
};
