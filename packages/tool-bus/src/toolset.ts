// Minimal, typed model-toolset adapter.
//
// connectai's inference chokepoint (@connectai/inference) is request/response
// (generateText through the Vercel AI Gateway), not an AI-SDK `streamText`
// loop, so the bus does NOT depend on the `ai` package. Instead it defines
// this minimal `ToolSet` / `CompiledTool` shape: the exact surface a model
// loop needs to expose a tool to the model and execute a tool call. F3's
// loop (or a future AI-SDK adapter) consumes this shape; the `inputSchema`
// is a real zod object so the loop can both advertise the JSON Schema to the
// model and validate the model's arguments before `execute`.
//
// The load-bearing property: every `CompiledTool.execute` produced by
// `compile.ts` routes through `dispatchToolCall`. The model cannot reach a
// tool body except through the bus (the no-bypass guarantee).

import type { z } from "zod";

/** Per-call options the model loop threads into a tool execution. */
export interface ToolExecOptions {
  /** Stable per-call id from the model turn; becomes the ledger toolCallId. */
  readonly toolCallId: string;
  /** Optional per-call abort signal. */
  readonly abortSignal?: AbortSignal;
}

/**
 * One model-visible tool. `inputSchema` is the validated argument shape; its
 * inferred type flows into `execute`. `execute` is the ONLY path to the tool
 * body and always routes through the dispatch chokepoint.
 */
export interface CompiledTool<
  Schema extends z.ZodObject = z.ZodObject,
> {
  readonly description: string;
  readonly inputSchema: Schema;
  readonly execute: (
    input: z.infer<Schema>,
    options: ToolExecOptions,
  ) => Promise<unknown>;
}

/** The model-facing toolset: tool name -> compiled tool. */
export type ToolSet = Record<string, CompiledTool>;
