// Query-layer binding to @connectai/tool-bus.
//
// This is the apps/api seam onto the typed tool/query bus (F6). It binds the
// two server-only values the model can never set:
//   - `workspaceId`: taken from the verified session via AppContext.actor
//     (SR-1; never a model argument);
//   - the `as_of` transaction-time clock: taken from AppContext.now
//     server-side (retrieval-tools-and-eval.md; never a model argument).
//
// It exposes both intents from the spec's orchestration section:
//   - `dispatchQueryTool` for a single-tool (trivial) intent: bind the
//     envelope + runCtx and call dispatchToolCall directly;
//   - `compileWorkspaceToolset` for a composite intent: hand the compiled
//     toolset (every execute routed through the bus) to the F3 inference
//     loop.
//
// The bus's `dispatchToolCall` already asserts workspace equivalence and
// audits every call; this binding's job is purely to construct the
// session-bound envelope/runCtx so no caller upstream can inject a workspace.

import {
  dispatchToolCall,
  compileTools,
  freezeRunContext,
  InitiatorType,
  AccessLevel,
  type CompiledToolSet,
} from "@connectai/tool-bus";
import type { AppResult } from "../../result.js";
import type { AppContext } from "../../context.js";

/**
 * Build the session-bound RunContext for the owner. The owner holds READ on
 * the brain (every query tool) and WRITE on actions (subject to F7 approval).
 * The clock (`ctx.now`) is the server-bound as_of value; it is NOT placed on
 * any tool input, only carried for the retrieval primitive to read.
 */
function ownerRunContext(ctx: AppContext) {
  return freezeRunContext({
    workspaceId: ctx.actor.workspaceId,
    initiator: { type: InitiatorType.USER, userId: ctx.actor.userId },
    permissions: {
      capabilities: {
        "brain.read": AccessLevel.READ,
        "action.write": AccessLevel.WRITE,
      },
    },
  });
}

/**
 * Single-tool (trivial) intent. The router has already selected a tool name +
 * its model-visible arguments; this binds the workspace + clock out-of-band
 * and dispatches through the bus. `as_of` (the server clock) is threaded as
 * the dispatch's logical time and is never merged into `modelArgs`.
 */
export async function dispatchQueryTool(
  ctx: AppContext,
  toolName: string,
  modelArgs: unknown,
  options?: { toolCallId?: string; abortSignal?: AbortSignal },
): Promise<AppResult<unknown>> {
  return dispatchToolCall({
    toolName,
    input: modelArgs,
    runCtx: ownerRunContext(ctx),
    workspaceId: ctx.actor.workspaceId,
    // Read-side query tools have no proposed write.
    proposedActionId: null,
    toolCallId: options?.toolCallId ?? ctx.requestId,
    abortSignal: options?.abortSignal ?? new AbortController().signal,
    extras: {},
  });
}

/**
 * Composite intent. Compile the workspace's tool surface into the model
 * toolset (every execute routed through the bus) and hand it to the F3
 * inference loop. `include` optionally narrows the surface; omitted = the
 * full MVP-0 catalog.
 */
export function compileWorkspaceToolset(
  ctx: AppContext,
  include?: readonly string[],
): AppResult<CompiledToolSet> {
  return compileTools({
    runCtx: ownerRunContext(ctx),
    workspaceId: ctx.actor.workspaceId,
    include,
  });
}
