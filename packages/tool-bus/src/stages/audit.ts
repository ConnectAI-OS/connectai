// withAudit — two-phase audit middleware over an injected LedgerPort.
//
// Lifted from Stafr's dispatch/audit.ts (the two-phase shape +
// canonicalize/sha256/redaction helpers). The Prisma + SECURITY-DEFINER
// audit writer is replaced by an injected LedgerPort (the F7 seam). The
// redaction-before-hash invariant is preserved and BINDING:
//
//   - Phase 1: BEFORE next(), redact the input via the tool's `persistence`
//     redactor, canonicalize, sha256 -> inputHash; insert a PENDING ledger
//     row through the port. A comms body is replaced by a redacted sentinel
//     BEFORE it is ever hashed or written (.claude/rules/database.md
//     section 4).
//   - Phase 2: AFTER next() (or after a throw), redact + hash the output and
//     finalize the ledger row with ok / errorCode / externalEntityId. A tool
//     that throws still finalizes as a failure, then re-throws so the
//     dispatch boundary converts it to an AppResult.
//
// withAudit takes the LedgerPort via a factory (`makeWithAudit(port)`) so the
// stage is testable with the in-memory port and F7 can bind the real writer.

import { createHash } from "node:crypto";
import { err, type AppResult } from "@cobrain/result";
import {
  getToolMetadata,
  redactToolInputForPersistence,
  redactToolOutputForPersistence,
} from "../registry.js";
import type { ToolHandler, ToolMiddleware } from "../pipeline.js";
import type { LedgerPort } from "../ports/ledger.js";

export const RUNTIME_ERROR_AUDIT_INFRA = "AUDIT_INFRA_FAILURE";

/** Canonicalize with sorted keys so structurally-equal payloads hash identically. */
export function canonicalize(v: unknown): string {
  return JSON.stringify(v, sortReplacer);
}

function sortReplacer(_k: string, v: unknown): unknown {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const out: Record<string, unknown> = {};
    const obj = v as Record<string, unknown>;
    for (const k of Object.keys(obj).sort()) out[k] = obj[k];
    return out;
  }
  return v;
}

export function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Build the audit middleware bound to a specific LedgerPort. F6 binds the
 * in-memory port; F7 binds the hashed ActionLedgerEntry writer.
 */
export function makeWithAudit(port: LedgerPort): ToolMiddleware {
  const mw: ToolMiddleware = <T>(next: ToolHandler<T>): ToolHandler<T> => {
    return async (envelope) => {
      const meta = getToolMetadata(envelope.toolName);
      if (!meta) {
        return err({
          code: "TOOL_NOT_REGISTERED",
          message: `tool ${envelope.toolName} not registered`,
          statusHint: 500,
        }) as AppResult<T>;
      }

      // Redaction BEFORE hash (BINDING). The redactor runs first; the raw
      // input is never hashed or written to the ledger.
      const inputHash = sha256(
        canonicalize(
          redactToolInputForPersistence(envelope.toolName, envelope.input),
        ),
      );
      const verb = meta.audit.verbInferrer(envelope.input);

      let ledgerId: string;
      try {
        ledgerId = await port.insertPending({
          workspaceId: envelope.workspaceId,
          proposedActionId: envelope.proposedActionId,
          toolCallId: envelope.toolCallId,
          toolName: meta.name,
          externalSystem: meta.audit.externalSystem,
          verb,
          inputHash,
          initiator: {
            type: envelope.runCtx.initiator.type,
            userId: envelope.runCtx.initiator.userId,
          },
        });
      } catch (e) {
        return err({
          code: RUNTIME_ERROR_AUDIT_INFRA,
          message: `failed to insert PENDING ledger row: ${
            e instanceof Error ? e.message : String(e)
          }`,
          statusHint: 500,
        }) as AppResult<T>;
      }

      // Stamp the id so downstream stages / resume can reuse it.
      (envelope.extras as { auditId?: string }).auditId = ledgerId;

      let result: AppResult<T>;
      try {
        result = await next(envelope);
      } catch (e) {
        // Tool body threw: finalize as failure, then re-throw at the
        // boundary so the dispatch try/catch converts it to an AppResult.
        await finalizeBestEffort(port, {
          ledgerId,
          outputHash: null,
          ok: false,
          errorCode: `THROWN/${e instanceof Error ? e.name : "Error"}`,
          externalEntityId: null,
        });
        throw e;
      }

      const outputHash = result.ok
        ? sha256(
            canonicalize(
              redactToolOutputForPersistence(envelope.toolName, result.data),
            ),
          )
        : null;
      const externalEntityId = result.ok
        ? meta.audit.entityIdInferrer(result.data)
        : null;
      const errorCode = result.ok ? null : result.error.code;

      await finalizeBestEffort(port, {
        ledgerId,
        outputHash,
        ok: result.ok,
        errorCode,
        externalEntityId,
      });

      return result;
    };
  };
  return mw;
}

async function finalizeBestEffort(
  port: LedgerPort,
  entry: {
    ledgerId: string;
    outputHash: string | null;
    ok: boolean;
    errorCode: string | null;
    externalEntityId: string | null;
  },
): Promise<void> {
  try {
    await port.finalize(entry);
  } catch (e) {
    // A finalize failure must not mask the tool's real outcome. Log + move
    // on; F7's hashed writer adds an ORPHAN watermark sweep for stuck rows.
    console.error(
      `[tool-bus/audit] ledger finalize failed for ${entry.ledgerId}:`,
      e instanceof Error ? e.message : String(e),
    );
  }
}
