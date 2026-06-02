// LedgerPort: the F7 seam for the hashed ActionLedgerEntry writer.
//
// The audit stage (stages/audit.ts) is two-phase: it inserts a PENDING row
// before execution and finalizes it (outcome + output hash) after. F6 does
// NOT implement the real per-row integrity hash chain or the
// SECURITY-DEFINER finalize (both F7 / ERD section 4.16). Instead the stage
// writes through this injected port, and F6 binds an in-memory default. F7
// swaps in an implementation backed by the real `ActionLedgerEntry` model
// (append-only, prevHash/integrityHash chain, attributable approver).
//
// This is a typed extension point, not a stringly-typed TODO. The shapes
// below are the contract F7's writer must satisfy.

/** Phase-1 PENDING insert payload. All hashes are over REDACTED input/output. */
export interface LedgerPendingEntry {
  readonly workspaceId: string;
  /** The ProposedAction this ledger row belongs to (null for read-side queries). */
  readonly proposedActionId: string | null;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly externalSystem: string | null;
  readonly verb: string;
  /** sha256(canonicalize(redactInput(input))). Never the raw input. */
  readonly inputHash: string;
  readonly initiator: { readonly type: string; readonly userId?: string };
}

/** Phase-2 finalize payload. */
export interface LedgerFinalizeEntry {
  /** The opaque id the port returned from insertPending. */
  readonly ledgerId: string;
  /** sha256(canonicalize(redactOutput(output))) on success, null on failure. */
  readonly outputHash: string | null;
  readonly ok: boolean;
  readonly errorCode: string | null;
  readonly externalEntityId: string | null;
}

/**
 * The injectable ledger writer. F6 default is in-memory; F7 binds the
 * hashed `ActionLedgerEntry` writer + finalize.
 */
export interface LedgerPort {
  /** Insert the PENDING row, returning its opaque id for finalize. */
  insertPending(entry: LedgerPendingEntry): Promise<string>;
  /** Flip PENDING -> finalized with the outcome + output hash. */
  finalize(entry: LedgerFinalizeEntry): Promise<void>;
}

/** A recorded in-memory ledger row (the default port's storage shape). */
export interface InMemoryLedgerRow extends LedgerPendingEntry {
  readonly ledgerId: string;
  status: "PENDING" | "FINALIZED";
  outputHash: string | null;
  ok: boolean | null;
  errorCode: string | null;
  externalEntityId: string | null;
}

/**
 * The F6 default LedgerPort: an in-memory, inspectable store. Not durable,
 * not the real hashed ledger. F7 replaces it. Exposes `rows()` so tests can
 * assert pending+finalize were called with the redacted hashes.
 */
export class InMemoryLedgerPort implements LedgerPort {
  private readonly store = new Map<string, InMemoryLedgerRow>();
  private seq = 0;

  async insertPending(entry: LedgerPendingEntry): Promise<string> {
    const ledgerId = `ledger_${++this.seq}`;
    this.store.set(ledgerId, {
      ...entry,
      ledgerId,
      status: "PENDING",
      outputHash: null,
      ok: null,
      errorCode: null,
      externalEntityId: null,
    });
    return ledgerId;
  }

  async finalize(entry: LedgerFinalizeEntry): Promise<void> {
    const row = this.store.get(entry.ledgerId);
    if (!row) {
      throw new Error(`ledger row ${entry.ledgerId} not found for finalize`);
    }
    row.status = "FINALIZED";
    row.outputHash = entry.outputHash;
    row.ok = entry.ok;
    row.errorCode = entry.errorCode;
    row.externalEntityId = entry.externalEntityId;
  }

  /** Test/inspection helper: snapshot of every recorded row. */
  rows(): readonly InMemoryLedgerRow[] {
    return Array.from(this.store.values());
  }

  clear(): void {
    this.store.clear();
    this.seq = 0;
  }
}
