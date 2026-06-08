// appendLedgerEntry: the hash-chained ActionLedgerEntry writer (F7).
//
// Ported from the predecessor repair_audit_finalize migration's write half: take a
// per-workspace `pg_advisory_xact_lock(hashtext(workspaceId))` FIRST, read the
// workspace chain head, set prevHash, compute integrityHash, then create the
// row. The advisory lock is the load-bearing fix: connectai's ActionLedgerEntry
// has prevHash/integrityHash but NO serialization, so two concurrent appends in
// one workspace would both read the same head and fork the chain. The xact lock
// serializes read-head + append and auto-releases on commit.
//
// The CALLER owns the transaction (the lock is xact-scoped, so the read-head +
// create MUST run on the same lock-holding tx connection). `createDatabaseLedgerPort`
// is the @connectai/tool-bus LedgerPort adapter: it opens its own tx and calls
// appendLedgerEntry, so the bus's audit stage writes through the real hashed
// ledger.
//
// REDACTION-BEFORE-HASH (BINDING, .claude/rules/database.md section 4): the
// inputSummary / bodySnapshot handed in are ALREADY redacted (the bus audit
// stage applies each tool's persistence redactor before building the entry).
// The hash is computed over the redacted material; the port never sees a raw
// comms body.

import { Prisma, ActionOutcome } from "../generated/prisma/index.js";
import type { PrismaClient } from "../generated/prisma/index.js";
import { type AppResult } from "@connectai/result";
import { computeIntegrityHash } from "./integrity.js";

/** The redacted material + metadata for one ledger append. */
export interface AppendLedgerInput {
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly proposedActionId: string | null;
  /** Session-bound approver user id (SR-1). Required by the schema. */
  readonly approvedByUserId: string;
  /** Initiator descriptor (e.g. "USER:<id>" or "LOOP"). */
  readonly actor: string;
  readonly actionType: string;
  /** Redacted, structured input summary. Never the raw input. */
  readonly inputSummary: Prisma.InputJsonValue;
  /** Redacted comms-body sentinel, or null when the tool has no comms body. */
  readonly bodySnapshot: string | null;
  readonly outcome: ActionOutcome;
  /** Optional redacted detail (error code, partial reason, external id). */
  readonly outcomeDetail?: Prisma.InputJsonValue | null;
  readonly screenshotRef?: string | null;
}

/** The minimal subset of the chain head we read to set prevHash. */
interface ChainHead {
  readonly integrityHash: string;
}

/**
 * Append one hash-chained ActionLedgerEntry row inside the caller's tx.
 *
 * Steps (the order is load-bearing):
 *   1. SELECT pg_advisory_xact_lock(hashtext(workspaceId)) on the tx connection
 *      so all same-workspace appends serialize behind one in-flight append.
 *   2. Read the workspace chain head (createdAt DESC, id DESC) -> prevHash.
 *   3. Compute integrityHash over the REDACTED material via computeIntegrityHash.
 *   4. Create the row.
 *
 * The lock auto-releases on commit/rollback. Returns the new row id.
 */
export async function appendLedgerEntry(
  tx: Prisma.TransactionClient,
  input: AppendLedgerInput,
): Promise<{ id: string; prevHash: string | null; integrityHash: string }> {
  // 1. Per-workspace advisory xact lock. hashtext() folds the workspaceId into
  //    the int4 advisory-lock key space; two appends in the same workspace block
  //    each other here, so the read-head below sees the prior append's committed
  //    row. The lock is xact-scoped (auto-released on commit) and MUST run on
  //    this same tx connection (a separate-pool read would bypass it).
  // pg_advisory_xact_lock returns void; use $executeRaw (a $queryRaw would try
  // to deserialize the void column and fail). The parameter binds the
  // workspaceId so hashtext() folds it into the advisory-lock key space.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.workspaceId}))`;

  // 2. Read the workspace chain head. ORDER BY createdAt DESC, id DESC matches
  //    the verifier's ascending walk tie-break (createdAt ASC, id ASC) so
  //    append-order and walk-order agree even when two rows share a createdAt
  //    millisecond.
  const head = await tx.actionLedgerEntry.findFirst({
    where: { workspaceId: input.workspaceId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { integrityHash: true },
  });
  const prevHash: string | null = (head as ChainHead | null)?.integrityHash ?? null;

  // 3 + 4. We need the row's createdAt to be the SAME value the hash covers, so
  //    we stamp createdAt explicitly here (rather than relying on the DB default)
  //    and hash that exact instant. The verifier re-renders the stored createdAt
  //    the same way.
  const createdAt = new Date();
  const integrityHash = computeIntegrityHash(prevHash, {
    actionType: input.actionType,
    inputSummary: input.inputSummary,
    bodySnapshot: input.bodySnapshot,
    outcome: input.outcome,
    createdAt,
  });

  const row = await tx.actionLedgerEntry.create({
    data: {
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      proposedActionId: input.proposedActionId,
      approvedByUserId: input.approvedByUserId,
      actor: input.actor,
      actionType: input.actionType,
      inputSummary: input.inputSummary,
      bodySnapshot: input.bodySnapshot,
      outcome: input.outcome,
      outcomeDetail:
        input.outcomeDetail === null || input.outcomeDetail === undefined
          ? Prisma.JsonNull
          : input.outcomeDetail,
      screenshotRef: input.screenshotRef ?? null,
      prevHash,
      integrityHash,
      createdAt,
    },
    select: { id: true },
  });

  return { id: row.id, prevHash, integrityHash };
}
