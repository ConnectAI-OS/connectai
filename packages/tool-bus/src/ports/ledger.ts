// LedgerPort: the F7 seam for the hashed ActionLedgerEntry writer.
//
// F7 (planning/specs/foundation-lift/F7-approval-ledger.md) does a SINGLE
// inline append over the REDACTED payload (NOT a two-phase PENDING/CONFIRMED
// outbox). The real @connectai/database writer computes prevHash/integrityHash
// ITSELF, under a per-workspace `pg_advisory_xact_lock(hashtext(workspaceId))`,
// from the canonical redacted row material (the chain is the port's concern,
// not the bus's). So the port's contract is a single `append(entry)` that
// takes the redacted material + metadata and returns the new row id.
//
// This file owns the TYPED CONTRACT plus F6's in-memory default. F7 binds the
// real `@connectai/database` hashed-ledger writer (`appendLedgerEntry`), which
// owns the canonical chain material: it derives prevHash from the workspace
// chain head and computes integrityHash from `(prevHash ?? '') +
// canonicalize(material)` under the advisory lock. F6's InMemoryLedgerPort
// computes a simple chain hash for tests; it is NOT the durable hashed ledger.
//
// REDACTION-BEFORE-WRITE (BINDING, .claude/rules/database.md section 4): the
// audit stage applies each tool's `persistence` redactors BEFORE building the
// entry, so the material handed to `append` is already redacted. The port
// never sees a raw comms body.

import { createHash } from "node:crypto";
import type { AppResult } from "@connectai/result";

/**
 * The ledger outcome of an act. Mirrors the @connectai/database `ActionOutcome`
 * enum (SUCCESS / FAILED / PARTIAL); kept as a string-literal union here so
 * the bus does not depend on @connectai/database. F7's writer maps it to the
 * Prisma enum.
 */
export type LedgerOutcome = "SUCCESS" | "FAILED" | "PARTIAL";

/**
 * A single inline ledger append. Carries the REDACTED material + metadata F7
 * needs to write a hash-chained `ActionLedgerEntry` row. The PORT computes
 * prevHash/integrityHash from this material (F7 under the advisory lock; F6's
 * in-memory port a simple chain hash). Every text field that could carry a
 * comms body (`inputSummary`, `bodySnapshot`) is ALREADY redacted by the audit
 * stage before it reaches here.
 */
export interface LedgerAppendEntry {
  readonly workspaceId: string;
  /** The ProposedAction this row belongs to (null for read-side queries). */
  readonly proposedActionId: string | null;
  /** The Connection the act ran against (null when no connector was involved). */
  readonly connectionId: string | null;
  /** The actor that drove the call (initiator type + optional approver user id). */
  readonly actor: { readonly type: string; readonly userId?: string };
  /** The AuditVerb for this call (QUERY / SEND / CREATE / UPDATE / ...). */
  readonly actionType: string;
  /**
   * Redacted, structured summary of the (declared-only) tool input. The audit
   * stage builds this from the schema-stripped input run through the tool's
   * `persistence.input` redactor. Never the raw input.
   */
  readonly inputSummary: unknown;
  /**
   * Redacted sentinel for a comms body (e.g. "[REDACTED:body]"), or null when
   * the tool has no comms body. NEVER the real body
   * (.claude/rules/database.md section 4).
   */
  readonly bodySnapshot: string | null;
  /** The act outcome: SUCCESS / FAILED / PARTIAL. */
  readonly outcome: LedgerOutcome;
  /** Optional redacted detail (error code, partial reason). */
  readonly outcomeDetail?: unknown;
  /** Optional reference to a stored screenshot artifact. */
  readonly screenshotRef?: string | null;
  /** When the act occurred (ISO string). F7 renders the chain timestamp from this. */
  readonly occurredAt: string;
}

/**
 * The injectable ledger writer. F6 default is in-memory (simple chain hash for
 * tests); F7 binds the real `@connectai/database` hashed `ActionLedgerEntry`
 * writer, which computes prevHash/integrityHash under the per-workspace
 * advisory lock and owns the canonical chain material.
 *
 * Single inline append over the redacted payload (no two-phase outbox per F7's
 * MVP scope cut). Returns the new row id wrapped in an AppResult so a write
 * failure surfaces as a structured error, not a throw.
 */
export interface LedgerPort {
  append(entry: LedgerAppendEntry): Promise<AppResult<{ id: string }>>;
}

/** A recorded in-memory ledger row (the default port's storage shape). */
export interface InMemoryLedgerRow extends LedgerAppendEntry {
  readonly id: string;
  /** Chain link to the prior row in the same workspace (simple test chain). */
  readonly prevHash: string | null;
  /** Simple chain hash over (prevHash ?? '') + canonical material (test only). */
  readonly integrityHash: string;
}

/**
 * The F6 default LedgerPort: an in-memory, inspectable store that computes a
 * SIMPLE per-workspace chain hash so tests can assert the append carried the
 * redacted payload and that the chain links. NOT durable, NOT the real F7
 * hashed ledger. F7 replaces it with the @connectai/database writer. Exposes
 * `rows()` so tests can assert `append` was called with the redacted material.
 */
export class InMemoryLedgerPort implements LedgerPort {
  private readonly store: InMemoryLedgerRow[] = [];
  private readonly headByWorkspace = new Map<string, string>();
  private seq = 0;

  async append(entry: LedgerAppendEntry): Promise<AppResult<{ id: string }>> {
    const id = `ledger_${++this.seq}`;
    const prevHash = this.headByWorkspace.get(entry.workspaceId) ?? null;
    const integrityHash = simpleChainHash(prevHash, entry);
    this.store.push({ ...entry, id, prevHash, integrityHash });
    this.headByWorkspace.set(entry.workspaceId, integrityHash);
    return { ok: true, data: { id } };
  }

  /** Test/inspection helper: snapshot of every recorded row. */
  rows(): readonly InMemoryLedgerRow[] {
    return [...this.store];
  }

  clear(): void {
    this.store.length = 0;
    this.headByWorkspace.clear();
    this.seq = 0;
  }
}

/**
 * A simple, deterministic chain hash for the in-memory port ONLY. F7's real
 * writer uses the pinned @connectai/database `computeIntegrityHash`; this is a
 * stand-in so tests can observe a linked chain without pulling in the DB.
 */
function simpleChainHash(
  prevHash: string | null,
  entry: LedgerAppendEntry,
): string {
  const material = JSON.stringify({
    actionType: entry.actionType,
    inputSummary: entry.inputSummary,
    bodySnapshot: entry.bodySnapshot,
    outcome: entry.outcome,
    occurredAt: entry.occurredAt,
  });
  return createHash("sha256")
    .update((prevHash ?? "") + material, "utf8")
    .digest("hex");
}
