// dispatchToolCall: the typed pipeline chokepoint.
//
// The single legal entry point for every tool/query call in connectai. The
// composed stage order is load-bearing:
//   - withWorkspaceAuth runs first (denied calls never reach audit/execute)
//   - withApprovalGate runs before withAudit (no ledger pollution on an
//     unapproved write action)
//   - withAudit wraps withToolExecution (the ledger row exists even if the
//     body throws; finalize-on-throw lives in the audit stage)
//
// The composed pipeline is wrapped in a top-level try/catch so a synchronous
// throw from any stage is converted into an AppResult error rather than
// escaping as a rejected Promise. This preserves the AppResult boundary
// contract end-to-end (no throwing across the dispatch boundary).
//
// The audit stage is bound to a LedgerPort. F6 binds the in-memory default;
// `setLedgerPort` is the F7 seam to swap in the hashed ActionLedgerEntry
// writer at boot. Re-binding rebuilds the composed pipeline.

import { z } from "zod";
import { err, type AppResult } from "@connectai/result";
import { pipeline, type ToolCallEnvelope, type ToolHandler } from "./pipeline.js";
import { withWorkspaceAuth } from "./stages/auth.js";
import { withApprovalGate } from "./stages/approval.js";
import { makeWithAudit } from "./stages/audit.js";
import { withToolExecution } from "./stages/execute.js";
import { getInternalToolMetadata } from "./registry.js";
import {
  InMemoryLedgerPort,
  type LedgerPort,
} from "./ports/ledger.js";

export const RUNTIME_ERROR_DISPATCH_INFRA = "DISPATCH_INFRA_FAILURE";
/** A schema-invalid model input surfaced at the dispatch boundary (trivial path). */
export const RUNTIME_ERROR_INVALID_TOOL_INPUT = "INVALID_TOOL_INPUT";

/** The F6 default ledger port (in-memory). F7 swaps via setLedgerPort. */
let activeLedgerPort: LedgerPort = new InMemoryLedgerPort();

function compose(port: LedgerPort): ToolHandler<unknown> {
  return pipeline<unknown>(
    withWorkspaceAuth,
    withApprovalGate,
    makeWithAudit(port),
    withToolExecution,
  );
}

let composedDispatch: ToolHandler<unknown> = compose(activeLedgerPort);

/**
 * F7 seam: bind a different LedgerPort (the hashed ActionLedgerEntry writer)
 * and rebuild the composed pipeline. Returns the previous port so a test or
 * a scoped boot can restore it.
 *
 * tt-2 (BOOT-ONLY): this mutates a PROCESS-GLOBAL singleton. It is intended to
 * be called ONCE at boot (or per-test in setup), NEVER per-request: a
 * per-request swap would race across concurrent dispatches sharing the
 * process. F8 / the loop should prefer a future explicit `Dispatcher` object
 * (a per-instance bus carrying its own LedgerPort) over this global seam, so
 * the port is bound by construction rather than by mutating module state.
 */
export function setLedgerPort(port: LedgerPort): LedgerPort {
  const previous = activeLedgerPort;
  activeLedgerPort = port;
  composedDispatch = compose(port);
  return previous;
}

/** The currently-bound ledger port (inspection / tests). */
export function getLedgerPort(): LedgerPort {
  return activeLedgerPort;
}

/**
 * Validate + strip the model-facing `input` against the registered tool's zod
 * `inputSchema` BEFORE it enters the pipeline. This is the single chokepoint
 * that makes the audit-stage "already schema-stripped" comment TRUE on EVERY
 * dispatch path (tb-2): the composite path (compile.ts) already parses, and now
 * the trivial path (dispatchQueryTool -> here) does too. Parsing here:
 *   - applies zod `.default(...)` (so `query_facts` `limit` becomes 50 instead
 *     of arriving `undefined` = an unbounded read);
 *   - STRIPS unknown keys (z.object strips by default; the registry already
 *     rejected open/passthrough/record schemas, so the strip is total).
 *
 * SCOPE-SAFE (SR-1): the out-of-band `workspaceId` / `as_of` clock / asOfClock
 * live on the ENVELOPE + runCtx, NEVER in `input`. The registry's
 * ForbiddenSchemaFieldError guard structurally bars them from any inputSchema,
 * so parsing `input` against the model-facing schema cannot touch them.
 *
 * Tools with no `inputSchema` (or an unregistered name) pass through unchanged:
 * a schema-less tool is never surfaced to the model and has nothing to
 * default/strip, and an unregistered name is rejected downstream by auth with
 * TOOL_NOT_REGISTERED (preserving that precise code + the no-ledger-row gate).
 */
function validateAndStripInput(
  envelope: ToolCallEnvelope,
): AppResult<ToolCallEnvelope> {
  const meta = getInternalToolMetadata(envelope.toolName);
  if (!meta || !meta.inputSchema) {
    return { ok: true, data: envelope };
  }
  const parsed = z.object(meta.inputSchema).safeParse(envelope.input);
  if (!parsed.success) {
    return err({
      code: RUNTIME_ERROR_INVALID_TOOL_INPUT,
      message: `${envelope.toolName}: ${parsed.error.message}`,
      statusHint: 400,
    });
  }
  return { ok: true, data: { ...envelope, input: parsed.data } };
}

/**
 * The single legal entry point for tool invocations. Every model-visible
 * tool's `execute` (built by compile.ts) and every direct query-layer call
 * routes through here. Returns AppResult at the boundary; a thrown error
 * from any stage becomes a DISPATCH_INFRA_FAILURE AppResult.
 */
export async function dispatchToolCall(
  envelope: ToolCallEnvelope,
): Promise<AppResult<unknown>> {
  try {
    // Parse + strip the model input against the registered schema FIRST so the
    // bounded default lands and unknown keys are dropped on EVERY path (the
    // trivial dispatchQueryTool path, not just the compiled toolset).
    const validated = validateAndStripInput(envelope);
    if (!validated.ok) return validated;
    return await composedDispatch(validated.data);
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_DISPATCH_INFRA,
      message: e instanceof Error ? e.message : "Unknown dispatch error",
      statusHint: 500,
    });
  }
}
