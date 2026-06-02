// compileTools — the no-bypass core.
//
// Lifted from Stafr's tools/compile.ts `buildAiSdkToolSet`, reduced to the
// no-bypass wrapper. Stafr's per-worker skill-catalog / WorkerEdge / pillar /
// toolScope machinery has no cobrain MVP-0 analog (one owner, one workspace,
// no worker graph) and is dropped. cobrain's `compile` = "wrap the registered
// tool surface (filtered to the run's allowed set) into the model ToolSet".
//
// For each registered tool with an `inputSchema`, build a CompiledTool whose
// `inputSchema` is `z.object(rawShape)` and whose only `execute` path is
// `dispatchToolCall`. The model cannot reach a tool body except through the
// bus. Tools WITHOUT an `inputSchema` are SKIPPED (not surfaced to the model
// unconstrained).
//
// `workspaceId` and the `as_of` clock are bound out-of-band: `compileTools`
// takes the session-bound `runCtx` + `workspaceId` and closes them over each
// tool's execute. They are NEVER tool arguments (the registry rejects them
// structurally; SR-1).

import { z } from "zod";
import { ok, type AppResult } from "@cobrain/result";
import {
  listRegisteredTools,
  type ToolMetadata,
} from "./registry.js";
import { dispatchToolCall } from "./dispatch.js";
import type { RunContext } from "./run-context.js";
import type { CompiledTool, ToolSet } from "./toolset.js";

export interface CompileArgs {
  /** Session-bound run context. Carries the workspace + initiator + permissions. */
  readonly runCtx: RunContext;
  /**
   * Session-bound workspace. Bound out-of-band by the query layer / loop.
   * Closed over each tool's execute; never a model argument.
   */
  readonly workspaceId: string;
  /**
   * Optional allow-list of tool names to surface. When omitted, every
   * registered tool with an inputSchema is compiled (MVP-0 default).
   */
  readonly include?: readonly string[];
}

export interface CompiledToolSet {
  /** Tool names surfaced to the model (post-filter, schema-bearing only). */
  readonly toolNames: readonly string[];
  /** Registry metadata for each surfaced tool. */
  readonly metadata: readonly ToolMetadata[];
  /** The model-facing toolset. Every execute routes through dispatchToolCall. */
  readonly aiSdkTools: ToolSet;
}

export function compileTools(args: CompileArgs): AppResult<CompiledToolSet> {
  const include = args.include ? new Set(args.include) : null;
  const surfaced: ToolMetadata[] = [];
  for (const meta of listRegisteredTools()) {
    if (include && !include.has(meta.name)) continue;
    // SKIP schema-less tools: a tool without an inputSchema cannot be safely
    // surfaced to the model (the model would generate arbitrary input).
    if (!meta.inputSchema) continue;
    surfaced.push(meta);
  }
  return ok({
    toolNames: surfaced.map((m) => m.name),
    metadata: surfaced,
    aiSdkTools: buildAiSdkToolSet(surfaced, args),
  });
}

/**
 * Build the model ToolSet. Each entry's `execute` redacts nothing here (the
 * audit stage owns persistence redaction) and routes through the typed
 * dispatch chokepoint so auth + approval + audit + execution run on every
 * model-invoked call. `proposedActionId` is null for the model path: a
 * read-side query has no proposed write, and a write action surfaces
 * AWAITING_APPROVAL until F7's gate records an approved ProposedAction.
 */
export function buildAiSdkToolSet(
  metadata: readonly ToolMetadata[],
  args: CompileArgs,
): ToolSet {
  const out: ToolSet = {};
  const { runCtx, workspaceId } = args;

  for (const meta of metadata) {
    if (!meta.inputSchema) continue;
    const inputSchema = z.object(meta.inputSchema);
    const toolName = meta.name;
    const compiled: CompiledTool<typeof inputSchema> = {
      description: meta.description ?? toolName,
      inputSchema,
      execute: async (input, options): Promise<unknown> => {
        const result = await dispatchToolCall({
          toolName,
          input,
          runCtx,
          workspaceId,
          proposedActionId: null,
          toolCallId: options.toolCallId,
          abortSignal: options.abortSignal ?? new AbortController().signal,
          extras: {},
        });
        if (!result.ok) {
          // Surface the structured AppError as a thrown tool-call error so
          // the model loop renders a tool-result-error. The dispatch
          // pipeline already audited it via withAudit.
          throw new Error(`${result.error.code}: ${result.error.message}`);
        }
        return result.data;
      },
    };
    out[toolName] = compiled as CompiledTool;
  }
  return out;
}
