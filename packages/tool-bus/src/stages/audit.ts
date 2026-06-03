// withAudit: single-append audit middleware over an injected LedgerPort.
//
// Reshaped to F7's contract (planning/specs/foundation-lift/F7-approval-ledger.md):
// F7 does ONE inline append over the REDACTED payload, and the port computes
// prevHash/integrityHash itself under a per-workspace advisory lock. So this
// stage no longer does a two-phase PENDING/finalize split; it does:
//
//   1. REDACT FIRST (BINDING): run the tool's `persistence.input` redactor
//      over the (already schema-stripped) input. The input reaching this stage
//      has been parsed + stripped against the registered zod inputSchema by
//      dispatchToolCall on EVERY path (the compiled-toolset path AND the
//      trivial dispatchQueryTool path), so unknown model-attached keys are
//      already gone and schema defaults are already applied. A comms body
//      becomes a redacted sentinel BEFORE it is ever written to the ledger
//      (.claude/rules/database.md section 4).
//   2. EXECUTE: run the rest of the pipeline (the tool body).
//   3. APPEND ONCE: build the redacted entry with the outcome
//      (SUCCESS / FAILED) and `port.append(...)` it. The port owns the chain.
//
// Finalize-on-throw is preserved: an execute that throws still appends a
// ledger row with `outcome: FAILED` (over the redacted material), then the
// throw is re-raised so the dispatch boundary converts it to an AppResult.
// An approval-pending tool never reaches this stage (the gate runs first and
// returns AWAITING_APPROVAL), so no append happens for it: fail-closed.
//
// withAudit takes the LedgerPort via a factory (`makeWithAudit(port)`) so the
// stage is testable with the in-memory port and F7 can bind the real writer.

import { createHash } from "node:crypto";
import { err, type AppResult } from "@connectai/result";
import {
  getInternalToolMetadata,
  redactToolInputForPersistence,
  redactToolOutputForPersistence,
  REDACTION_UNAVAILABLE,
} from "../registry.js";
import type { ToolHandler, ToolMiddleware } from "../pipeline.js";
import type { LedgerOutcome, LedgerPort } from "../ports/ledger.js";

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
      const meta = getInternalToolMetadata(envelope.toolName);
      if (!meta) {
        return err({
          code: "TOOL_NOT_REGISTERED",
          message: `tool ${envelope.toolName} not registered`,
          statusHint: 500,
        }) as AppResult<T>;
      }

      // REDACTION BEFORE WRITE (BINDING). The redactor runs first; the raw
      // input is never written to the ledger. The input reaching this stage
      // is already schema-stripped to declared fields by dispatchToolCall's
      // parse-and-strip (tb-2), on the trivial path as well as the compiled
      // path, so no model-attached extra key reaches the redacted summary.
      const redacted = redactToolInputForPersistence(
        envelope.toolName,
        envelope.input,
      );
      // FAIL CLOSED (cc-0): a tool with no persistence.input redactor must NEVER
      // have its RAW input hashed/stored. redactToolInputForPersistence returns
      // the REDACTION_UNAVAILABLE sentinel in that case; substitute a hard
      // redaction placeholder (NOT the raw input) so the row records that an
      // action occurred while the payload stays redacted. The previous `?? input`
      // fallback failed OPEN and let raw values reach the ledger.
      const inputSummary =
        redacted === REDACTION_UNAVAILABLE
          ? { "[REDACTED]": "no-redactor" }
          : redacted;
      const actionType = meta.audit.verbInferrer(envelope.input);
      const occurredAt = new Date().toISOString();
      const actor = {
        type: envelope.runCtx.initiator.type,
        userId: envelope.runCtx.initiator.userId,
      };
      const connectionId = envelope.extras.connectionId ?? null;

      let result: AppResult<T>;
      try {
        result = await next(envelope);
      } catch (e) {
        // Tool body threw: append a FAILED ledger row (redacted), then
        // re-throw so the dispatch try/catch converts it to an AppResult.
        await appendBestEffort(port, {
          workspaceId: envelope.workspaceId,
          proposedActionId: envelope.proposedActionId,
          connectionId,
          actor,
          actionType,
          inputSummary,
          bodySnapshot: bodySentinel(inputSummary),
          outcome: "FAILED",
          outcomeDetail: {
            errorCode: `THROWN/${e instanceof Error ? e.name : "Error"}`,
          },
          occurredAt,
        });
        throw e;
      }

      const outcome: LedgerOutcome = result.ok ? "SUCCESS" : "FAILED";
      const outcomeDetail = result.ok
        ? {
            externalEntityId: meta.audit.entityIdInferrer(result.data),
            output: redactToolOutputForPersistence(
              envelope.toolName,
              result.data,
            ),
          }
        : { errorCode: result.error.code };

      const append = await appendBestEffort(port, {
        workspaceId: envelope.workspaceId,
        proposedActionId: envelope.proposedActionId,
        connectionId,
        actor,
        actionType,
        inputSummary,
        bodySnapshot: bodySentinel(inputSummary),
        outcome,
        outcomeDetail,
        occurredAt,
      });

      // Stamp the new ledger id so downstream stages / resume can reuse it.
      if (append) {
        (envelope.extras as { auditId?: string }).auditId = append;
      }

      return result;
    };
  };
  return mw;
}

/**
 * Derive the redacted comms-body sentinel from the already-redacted input
 * summary. When the redactor exposed a `body` field (the actions do, as
 * "[REDACTED:body]"), surface it as the row's bodySnapshot; otherwise null.
 */
function bodySentinel(inputSummary: unknown): string | null {
  if (inputSummary && typeof inputSummary === "object") {
    const body = (inputSummary as Record<string, unknown>)["body"];
    if (typeof body === "string") return body;
  }
  return null;
}

/**
 * Append the ledger row, returning the new row id on success. A write failure
 * must not mask the tool's real outcome: log and move on (F7's hashed writer
 * surfaces durable failures through its own integrity verifier).
 */
async function appendBestEffort(
  port: LedgerPort,
  entry: Parameters<LedgerPort["append"]>[0],
): Promise<string | null> {
  try {
    const result = await port.append(entry);
    if (!result.ok) {
      console.error(
        `[tool-bus/audit] ledger append returned error for ${entry.workspaceId}:`,
        result.error.code,
      );
      return null;
    }
    return result.data.id;
  } catch (e) {
    console.error(
      `[tool-bus/audit] ledger append threw for ${entry.workspaceId}:`,
      e instanceof Error ? e.message : String(e),
    );
    return null;
  }
}
