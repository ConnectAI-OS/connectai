// Audit-on-call seam. predecessor hard-wires its `dispatch/audit.ts`
// (insertPendingAuditRow / finalizeAuditRow against prisma.auditLog).
// connectai has no durable AuditLog chokepoint until F6/F7, and hard-wiring
// prisma.auditLog here would also collide with a future chokepoint lint
// rule. So the audit ledger is exposed as INJECTABLE two-phase hooks,
// default no-op, preserving predecessor's phase-1-PENDING / phase-2-FINALIZED
// SHAPE so the later wiring is mechanical: F7 attaches the real ledger
// without re-opening this package.
//
// Privacy (database.md): the hook payloads carry HASHES of the input /
// output, never the raw prompt or completion bodies. The chokepoint must
// not persist raw prompt bodies; audit hashes only.

import { createHash } from "node:crypto";

/** Phase-1 context handed to onCall BEFORE the SDK call. */
export interface AuditCallContext {
  readonly workspaceId: string;
  /** Optional correlation id (e.g. the proposed action this call serves). */
  readonly proposedActionId?: string;
  /** Catalog key / modelId actually resolved for this call. */
  readonly model: string;
  /** Provider label (e.g. GATEWAY). */
  readonly externalSystem: string;
  /** sha256 over the canonicalized inference fingerprint (system + messages + model). */
  readonly inputHash: string;
}

/** Phase-2 context handed to onCallFinalized AFTER the call resolves (ok or error). */
export interface AuditCallFinalizedContext {
  readonly workspaceId: string;
  readonly proposedActionId?: string;
  readonly model: string;
  readonly externalSystem: string;
  readonly inputHash: string;
  /** sha256 over the canonicalized output (finalText), or null on failure. */
  readonly outputHash: string | null;
  /** Whether the call succeeded. */
  readonly ok: boolean;
  /** Structured error code on failure, else null. */
  readonly errorCode: string | null;
}

/**
 * Pre-call (phase 1) hook. Default no-op. F7 attaches the durable PENDING
 * insert here. Returning a value is allowed (e.g. a row id) but ignored
 * by the chokepoint; finalize receives the same correlation fields.
 */
export type OnCallHook = (ctx: AuditCallContext) => void | Promise<void>;

/**
 * Post-call (phase 2) hook. Default no-op. F7 attaches the durable
 * finalize (CONFIRMED / ERROR) here. Runs on EVERY exit path so a future
 * ledger has no orphaned PENDING rows.
 */
export type OnCallFinalizedHook = (
  ctx: AuditCallFinalizedContext,
) => void | Promise<void>;

const NOOP_ON_CALL: OnCallHook = () => undefined;
const NOOP_ON_CALL_FINALIZED: OnCallFinalizedHook = () => undefined;

export const defaultOnCall: OnCallHook = NOOP_ON_CALL;
export const defaultOnCallFinalized: OnCallFinalizedHook =
  NOOP_ON_CALL_FINALIZED;

/**
 * Deterministic canonical JSON serialization (sorted keys) so two
 * structurally-identical inputs hash identically. Mirrors predecessor's
 * `canonicalize` from dispatch/audit.ts.
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = (val as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return val;
  });
}

/** sha256 hex digest. */
export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
