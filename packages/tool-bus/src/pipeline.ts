// Typed middleware pipeline for tool dispatch.
//
// Lifted verbatim from predecessor's dispatch/pipeline.ts composer. The envelope
// is re-keyed to connectai: predecessor's run/worker keys (runId / runStepId /
// workerId) are dropped in favor of `workspaceId` + `proposedActionId`, and
// `ToolCallExtras` no longer carries credential Buffer fields (no credential
// ever enters the envelope; the 2 write actions resolve on demand via the
// CredentialPort in the action body).
//
// `dispatchToolCall` (dispatch.ts) is composed via:
//   pipeline(
//     withWorkspaceAuth,
//     withApprovalGate,
//     withAudit,
//     withToolExecution,
//   )
//
// Each middleware is `(next: ToolHandler) => ToolHandler`. The pipeline
// composes from outermost to innermost so the LEFTMOST middleware runs
// first. Composition invariants (load-bearing):
//   - withWorkspaceAuth MUST run first (denied calls never reach audit/execute)
//   - withApprovalGate MUST run before withAudit (no audit pollution on
//     unapproved write actions)
//   - withAudit MUST wrap withToolExecution (the ledger row exists even if
//     the body throws; finalize-on-throw is part of the audit stage)

import type { AppResult } from "@connectai/result";
import type { RunContext } from "./run-context.js";

export interface ToolCallEnvelope {
  /** Tool name. */
  readonly toolName: string;
  /** Model-supplied argument payload. Pre-validation; middleware MUST treat as untrusted. */
  readonly input: unknown;
  /** Active run context; recursively frozen before this struct is built. */
  readonly runCtx: RunContext;
  /**
   * F1 session-derived workspace this call executes under. The connectai
   * re-key of predecessor's `runId`. Never model-settable; bound out-of-band by
   * the query layer / loop. `withWorkspaceAuth` asserts it equals
   * `runCtx.workspaceId`.
   */
  readonly workspaceId: string;
  /**
   * The ProposedAction this dispatch belongs to. The connectai re-key of
   * predecessor's `workerId`. `null` for read-side query tools (which have no
   * proposed write); non-null only when an approved write action is being
   * executed (F7/F8 own populating it). See spec R2.
   */
  readonly proposedActionId: string | null;
  /** Stable per-call id; pairs with proposedActionId for the ledger row. */
  readonly toolCallId: string;
  /** Per-call abort signal. */
  readonly abortSignal: AbortSignal;
  /**
   * In-pipeline scratch space. Middleware may stamp keys here for downstream
   * stages (for example withAudit stamps `auditId`). Keep the surface tight;
   * new keys land via explicit type extension. No credential ever lands here.
   */
  readonly extras: ToolCallExtras;
}

export interface ToolCallExtras {
  /** Stamped by withAudit so downstream stages / resume can reuse the id. */
  auditId?: string;
  /**
   * Set when a gated write action resumes from an approved ProposedAction
   * (F7/F8 own the resume path; F6 reserves the field).
   */
  approvedByProposedActionId?: string;
  /**
   * The Connection an act ran against, when known (the act path binds it
   * out-of-band; null for read-side queries). withAudit records it on the
   * ledger row's `connectionId`.
   */
  connectionId?: string;
}

export type ToolHandler<T = unknown> = (
  envelope: ToolCallEnvelope,
) => Promise<AppResult<T>>;

export type ToolMiddleware = <T>(next: ToolHandler<T>) => ToolHandler<T>;

/**
 * Compose middleware right-to-left: pipeline(a, b, c, inner) produces
 * a(b(c(inner))). `a` is the outermost wrapper, `inner` runs last.
 */
export function pipeline<T>(
  ...stages: [...ToolMiddleware[], ToolHandler<T>]
): ToolHandler<T> {
  if (stages.length === 0) {
    throw new Error("pipeline() requires at least one stage");
  }
  const inner = stages[stages.length - 1] as ToolHandler<T>;
  const middlewares = stages.slice(0, -1) as ToolMiddleware[];
  let composed: ToolHandler<T> = inner;
  for (let i = middlewares.length - 1; i >= 0; i--) {
    composed = middlewares[i]!(composed);
  }
  return composed;
}
