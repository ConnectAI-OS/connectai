// dispatchToolCall: the typed pipeline chokepoint.
//
// The single legal entry point for every tool/query call in cobrain. The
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

import { err, type AppResult } from "@cobrain/result";
import { pipeline, type ToolCallEnvelope, type ToolHandler } from "./pipeline.js";
import { withWorkspaceAuth } from "./stages/auth.js";
import { withApprovalGate } from "./stages/approval.js";
import { makeWithAudit } from "./stages/audit.js";
import { withToolExecution } from "./stages/execute.js";
import {
  InMemoryLedgerPort,
  type LedgerPort,
} from "./ports/ledger.js";

export const RUNTIME_ERROR_DISPATCH_INFRA = "DISPATCH_INFRA_FAILURE";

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
 * The single legal entry point for tool invocations. Every model-visible
 * tool's `execute` (built by compile.ts) and every direct query-layer call
 * routes through here. Returns AppResult at the boundary; a thrown error
 * from any stage becomes a DISPATCH_INFRA_FAILURE AppResult.
 */
export async function dispatchToolCall(
  envelope: ToolCallEnvelope,
): Promise<AppResult<unknown>> {
  try {
    return await composedDispatch(envelope);
  } catch (e) {
    return err({
      code: RUNTIME_ERROR_DISPATCH_INFRA,
      message: e instanceof Error ? e.message : "Unknown dispatch error",
      statusHint: 500,
    });
  }
}
