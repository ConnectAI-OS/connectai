// M4 per-read audit: one McpAccessLog row per MCP tool call.
//
// ActionLedgerEntry is a write-action ledger (requires connectionId + approver,
// hash-chained); an MCP READ has neither, so reads get this dedicated tenant log.
// returnedIds is the governed-raw egress receipt (which chunk/breadcrumb ids left
// ConnectAI for which client), satisfying database.md section 7. argsRedacted
// reuses the tool-bus persistence redactors for the bus-backed tools (the owner's
// free-text query/question never lands in the log). The write is best-effort: a
// failed audit logs loudly but never fails the read (read availability is not
// coupled to the log table; M5 may harden to fail-closed). No em dashes (CLAUDE.md).

import { randomUUID } from "node:crypto";
import { redactToolInputForPersistence, REDACTION_UNAVAILABLE } from "@connectai/tool-bus";
import { type Prisma, type PrismaClient } from "@connectai/database";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppLogger } from "../../application/context.js";
import type { McpPrincipal } from "./dev-principal.js";

/** Collect the chunk / citation / breadcrumb ids actually returned to the client. */
export function extractReturnedIds(result: CallToolResult): string[] {
  const ids = new Set<string>();
  const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
  const passages = Array.isArray(sc["passages"]) ? sc["passages"] : [];
  for (const p of passages) {
    const chunkId = (p as Record<string, unknown>)?.["chunkId"];
    if (typeof chunkId === "string") ids.add(chunkId);
  }
  const citations = Array.isArray(sc["citations"]) ? sc["citations"] : [];
  for (const c of citations) {
    const cc = (c ?? {}) as Record<string, unknown>;
    if (typeof cc["id"] === "string") ids.add(cc["id"] as string);
    const b = (cc["breadcrumb"] ?? {}) as Record<string, unknown>;
    if (typeof b["permalink"] === "string") ids.add(b["permalink"] as string);
  }
  return [...ids];
}

/**
 * Redact a tool's args for the audit. Bus-backed tools reuse the tool-bus
 * persistence redactor (keyed by the BUS tool name). For non-bus tools a free-text
 * `question` field is redacted defensively (no MCP tool sends one today since `ask`
 * was removed); everything else is recorded as-is (no free text).
 */
export function redactMcpArgs(busTool: string | null, args: unknown): unknown {
  if (busTool) {
    try {
      // FAIL CLOSED: a tool with no persistence.input redactor returns the
      // REDACTION_UNAVAILABLE sentinel (a Symbol); never let its raw args through.
      // (e.g. get_entity/query_facts/whats_changed have no redactor today.)
      const redacted = redactToolInputForPersistence(busTool, args);
      if (redacted === REDACTION_UNAVAILABLE || redacted == null) return { redacted: true };
      return redacted;
    } catch {
      return { redacted: true };
    }
  }
  const a = (args ?? {}) as Record<string, unknown>;
  // INTENTIONAL defense-in-depth (not dead code): no non-bus MCP tool sends a free-text
  // `question` today (list_sources sends no args; `ask` was removed), but this guard
  // ensures any future non-bus tool with such a field never lands raw in the audit log.
  if (typeof a["question"] === "string") return { ...a, question: "[REDACTED:question]" };
  return a;
}

export interface McpAccessLogEntry {
  workspaceId: string;
  sub: string;
  clientId: string;
  tool: string;
  argsRedacted: unknown;
  returnedIds: string[];
  correlationId: string;
  outcome: "SUCCESS" | "ERROR";
}

export async function writeMcpAccessLog(prisma: PrismaClient, entry: McpAccessLogEntry): Promise<void> {
  await prisma.mcpAccessLog.create({
    data: {
      workspaceId: entry.workspaceId,
      sub: entry.sub,
      clientId: entry.clientId,
      tool: entry.tool,
      argsRedacted: entry.argsRedacted as Prisma.InputJsonValue,
      returnedIds: entry.returnedIds as Prisma.InputJsonValue,
      // Egress is ungated (posture change 2026-06-19): MCP reads always egress the
      // governed-raw substrate to the owner agent. The McpAccessLog.rawEgress column
      // is retained as the egress receipt and is now always true.
      rawEgress: true,
      correlationId: entry.correlationId,
      outcome: entry.outcome,
    },
  });
}

export interface AuditWriter {
  prisma: PrismaClient;
  logger?: AppLogger;
}

/**
 * Wrap a tool handler so every call writes one McpAccessLog row (best-effort).
 * Generic over the handler's parsed arg type so it composes with each tool's
 * typed handler. `busTool` is the underlying tool-bus name (for redaction) or null
 * (ask, list_sources).
 */
export function auditedToolHandler<A>(
  toolName: string,
  busTool: string | null,
  principal: McpPrincipal,
  inner: (args: A) => Promise<CallToolResult>,
  audit: AuditWriter,
): (args: A) => Promise<CallToolResult> {
  return async function audited(args: A): Promise<CallToolResult> {
    const correlationId = randomUUID();
    const result = await inner(args);
    try {
      await writeMcpAccessLog(audit.prisma, {
        workspaceId: principal.workspaceId,
        sub: principal.userId,
        clientId: principal.clientId ?? "unknown",
        tool: toolName,
        argsRedacted: redactMcpArgs(busTool, args),
        returnedIds: extractReturnedIds(result),
        correlationId,
        outcome: result.isError ? "ERROR" : "SUCCESS",
      });
    } catch (err) {
      // Best-effort: never fail the read because the audit write failed.
      audit.logger?.error({ err, tool: toolName }, "mcp access-log write failed");
    }
    return result;
  };
}
