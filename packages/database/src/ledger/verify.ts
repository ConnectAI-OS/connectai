// verifyWorkspaceChain: the ActionLedgerEntry integrity verifier (F7).
//
// Ported from the predecessor cron-audit-integrity `checkWorkspaceChain` walker: walk
// one workspace's rows in chain order, recompute each row's integrityHash from
// the running prevHash + the row's REDACTED material, and compare to the stored
// integrityHash. Collect every divergent row id; do NOT abort on first
// divergence (an operator wants ALL tampered rows, not just the first).
//
// The recompute formula is `computeIntegrityHash` (integrity.ts), the SAME
// helper the writer (append.ts) uses, so the verifier mirrors the append
// byte-for-byte. The walk order (createdAt ASC, id ASC) is the exact reverse of
// the writer's chain-head selector (createdAt DESC, id DESC), so the rows are
// re-threaded in their original append order.
//
// MVP scope cut: no AuditChainWatermark, no pagination cursor, no ORPHAN /
// synthetic-marker handling (connectai writes one inline CONFIRMED row, never a
// synthetic chainHash:'' marker). A simple full-walk verify is enough at MVP
// volume (F7 spec).

import type { PrismaClient } from "../generated/prisma/index.js";
import { computeIntegrityHash } from "./integrity.js";

export type ChainVerifyOutcome = "MATCH" | "DIVERGE" | "EMPTY";

export interface ChainVerifyResult {
  readonly outcome: ChainVerifyOutcome;
  /** Row ids whose stored integrityHash did not match the recompute. */
  readonly divergentRowIds: string[];
  /** Total rows walked (diagnostic). */
  readonly rowsChecked: number;
}

/** The columns the recompute needs, in chain-walk order. */
interface WalkRow {
  readonly id: string;
  readonly actionType: string;
  readonly inputSummary: unknown;
  readonly bodySnapshot: string | null;
  readonly outcome: string;
  readonly createdAt: Date;
  readonly integrityHash: string;
}

/**
 * Verify one workspace's hash chain.
 *
 * Walks ActionLedgerEntry for the workspace in (createdAt ASC, id ASC) order,
 * threading `prevHash` across rows (the FIRST row's prevHash is null). For each
 * row recompute integrityHash from prevHash + the row's redacted material and
 * compare to the stored integrityHash. Divergent ids are collected; the walk
 * does NOT abort. The running prevHash uses the STORED hash (not the recompute)
 * so a single tampered row only flags itself, not every row after it.
 *
 * Returns:
 *   - EMPTY: the workspace has no ledger rows.
 *   - MATCH: every row's recompute equals its stored hash.
 *   - DIVERGE: at least one row diverged; `divergentRowIds` lists them.
 */
export async function verifyWorkspaceChain(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ChainVerifyResult> {
  const rows = (await prisma.actionLedgerEntry.findMany({
    where: { workspaceId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      actionType: true,
      inputSummary: true,
      bodySnapshot: true,
      outcome: true,
      createdAt: true,
      integrityHash: true,
    },
  })) as unknown as WalkRow[];

  if (rows.length === 0) {
    return { outcome: "EMPTY", divergentRowIds: [], rowsChecked: 0 };
  }

  const divergentRowIds: string[] = [];
  let prevHash: string | null = null;

  for (const row of rows) {
    const recomputed = computeIntegrityHash(prevHash, {
      actionType: row.actionType,
      inputSummary: row.inputSummary,
      bodySnapshot: row.bodySnapshot,
      outcome: row.outcome,
      createdAt: row.createdAt,
    });
    if (recomputed !== row.integrityHash) {
      divergentRowIds.push(row.id);
    }
    // Thread the STORED hash forward so operators see exactly which row was
    // tampered (a downstream row whose own material is intact will still match).
    prevHash = row.integrityHash;
  }

  return {
    outcome: divergentRowIds.length > 0 ? "DIVERGE" : "MATCH",
    divergentRowIds,
    rowsChecked: rows.length,
  };
}
