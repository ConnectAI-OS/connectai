// createDatabaseLedgerPort: the @connectai/tool-bus LedgerPort adapter (F7).
//
// The tool-bus audit stage is bound to a `LedgerPort` (an injectable
// `append(entry) -> AppResult<{id}>`). F6 ships an in-memory default; F7 binds
// THIS adapter at boot via `setLedgerPort(createDatabaseLedgerPort(prisma))`, so
// the bus writes through the real hashed ActionLedgerEntry chain.
//
// @connectai/database does NOT depend on @connectai/tool-bus (the dependency runs the
// other way), so the port's entry shape is mirrored here STRUCTURALLY. It must
// stay byte-compatible with @connectai/tool-bus's `LedgerAppendEntry`
// (packages/tool-bus/src/ports/ledger.ts); the adapter return type
// `AppResult<{id}>` is structurally the LedgerPort.append contract.
//
// The adapter opens its OWN tx and calls appendLedgerEntry under the
// per-workspace advisory lock. A write failure surfaces as a structured
// AppResult error (not a throw), matching the LedgerPort contract.

import { ActionOutcome, Prisma } from "../generated/prisma/index.js";
import type { PrismaClient } from "../generated/prisma/index.js";
import { ok, err, type AppResult } from "@connectai/result";
import { appendLedgerEntry } from "./append.js";

/** The act outcome as the bus sends it (mirrors LedgerOutcome). */
type PortLedgerOutcome = "SUCCESS" | "FAILED" | "PARTIAL";

/**
 * Structural mirror of @connectai/tool-bus `LedgerAppendEntry`. Kept in lockstep
 * with packages/tool-bus/src/ports/ledger.ts. The bus already redacted every
 * comms-body field before building this entry.
 */
export interface DatabaseLedgerAppendEntry {
  readonly workspaceId: string;
  readonly proposedActionId: string | null;
  readonly connectionId: string | null;
  readonly actor: { readonly type: string; readonly userId?: string };
  readonly actionType: string;
  readonly inputSummary: unknown;
  readonly bodySnapshot: string | null;
  readonly outcome: PortLedgerOutcome;
  readonly outcomeDetail?: unknown;
  readonly screenshotRef?: string | null;
  readonly occurredAt: string;
}

/** The LedgerPort contract (structural; mirrors @connectai/tool-bus). */
export interface DatabaseLedgerPort {
  append(
    entry: DatabaseLedgerAppendEntry,
  ): Promise<AppResult<{ id: string }>>;
}

const OUTCOME_MAP: Record<PortLedgerOutcome, ActionOutcome> = {
  SUCCESS: ActionOutcome.SUCCESS,
  FAILED: ActionOutcome.FAILED,
  PARTIAL: ActionOutcome.PARTIAL,
};

/** Render the bus actor descriptor into the ledger's `actor` string column. */
function actorString(actor: { type: string; userId?: string }): string {
  return actor.userId ? `${actor.type}:${actor.userId}` : actor.type;
}

/**
 * Build the @connectai/database-backed LedgerPort. Bound at boot via
 * `setLedgerPort(createDatabaseLedgerPort(prisma))`.
 *
 * The schema requires a non-null `connectionId` and `approvedByUserId`; the
 * model-driven act path always carries both (the act ran against a Connection
 * and was driven by an approved proposal whose approver is session-bound). If
 * either is missing the append returns a structured error rather than throwing,
 * preserving the LedgerPort AppResult boundary.
 */
export function createDatabaseLedgerPort(
  prisma: PrismaClient,
): DatabaseLedgerPort {
  return {
    async append(
      entry: DatabaseLedgerAppendEntry,
    ): Promise<AppResult<{ id: string }>> {
      if (!entry.connectionId) {
        return err({
          code: "LEDGER_CONNECTION_REQUIRED",
          message: "ActionLedgerEntry requires a connectionId; the act path must bind it.",
          statusHint: 500,
        });
      }
      if (!entry.actor.userId) {
        return err({
          code: "LEDGER_APPROVER_REQUIRED",
          message: "ActionLedgerEntry requires an approver userId (session-bound, SR-1).",
          statusHint: 500,
        });
      }

      try {
        const result = await prisma.$transaction(async (tx) =>
          appendLedgerEntry(tx, {
            workspaceId: entry.workspaceId,
            connectionId: entry.connectionId as string,
            proposedActionId: entry.proposedActionId,
            approvedByUserId: entry.actor.userId as string,
            actor: actorString(entry.actor),
            actionType: entry.actionType,
            inputSummary: (entry.inputSummary ?? null) as Prisma.InputJsonValue,
            bodySnapshot: entry.bodySnapshot,
            outcome: OUTCOME_MAP[entry.outcome],
            outcomeDetail:
              entry.outcomeDetail === undefined
                ? null
                : (entry.outcomeDetail as Prisma.InputJsonValue),
            screenshotRef: entry.screenshotRef ?? null,
          }),
        );
        return ok({ id: result.id });
      } catch (e) {
        return err({
          code: "LEDGER_APPEND_FAILED",
          message: e instanceof Error ? e.message : "ledger append failed",
          statusHint: 500,
        });
      }
    },
  };
}
