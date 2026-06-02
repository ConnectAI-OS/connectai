// Live ConnectorActPort (F7): routes the resume's act call to the F5 connector
// act() for the proposal's connection.
//
// The decision flow is connector-agnostic: it hands the ConnectorActPort the
// (workspaceId, connectionId, actionType, payload) and gets back an AppResult.
// THIS adapter resolves the workspace's connected provider account, builds the
// F5 connectors, maps the (redaction-free) action payload to a ConnectorAction,
// and calls act(). The payload here is the REAL action payload (draft/edited),
// NOT the redacted ledger material: redaction happens in resume.ts before the
// ledger write, never before the send.
//
// Resolution note: ProposedAction.connectionId references the brain-side
// Connection; the F5 connector factory keys on the OAuth-side ProviderAccount.
// The two pairs are linked by (workspaceId, provider) (schema.prisma F4
// reconciliation note). This adapter resolves the provider account for the
// workspace + provider and acts through it. If no READY account resolves, it
// returns a structured ACT_NOT_WIRED error (the resume then writes a FAILED
// ledger row and leaves the proposal retryable).

import { err, type AppResult } from "@cobrain/result";
import type { PrismaClient } from "@cobrain/database";
import {
  buildServerConnectors,
} from "@cobrain/connections";
import type { ConnectorAction } from "@cobrain/connectors-core";
import type {
  ActResult,
  ConnectorActPort,
} from "./resume.js";

/** Map a redaction-free action payload to a ConnectorAction. */
function toConnectorAction(args: {
  workspaceId: string;
  providerAccountId: string;
  actionType: string;
  payload: unknown;
}): AppResult<ConnectorAction> {
  const p = (args.payload ?? {}) as Record<string, unknown>;

  if (args.actionType === "draft_and_send_email") {
    const to = Array.isArray(p["to"]) ? (p["to"] as unknown[]) : [];
    const recipient = typeof to[0] === "string" ? (to[0] as string) : undefined;
    const body = typeof p["body"] === "string" ? (p["body"] as string) : "";
    const subject = typeof p["subject"] === "string" ? (p["subject"] as string) : undefined;
    return {
      ok: true,
      data: {
        kind: "email.send",
        workspaceId: args.workspaceId,
        providerAccountId: args.providerAccountId,
        to: recipient,
        subject,
        body,
      },
    };
  }

  if (args.actionType === "create_or_update_calendar_event") {
    return {
      ok: true,
      data: {
        kind: "calendar.event.create",
        workspaceId: args.workspaceId,
        providerAccountId: args.providerAccountId,
        summary: typeof p["title"] === "string" ? (p["title"] as string) : "",
        description:
          typeof p["description"] === "string" ? (p["description"] as string) : undefined,
        start: typeof p["startTime"] === "string" ? (p["startTime"] as string) : "",
        end: typeof p["endTime"] === "string" ? (p["endTime"] as string) : "",
        timeZone: typeof p["timeZone"] === "string" ? (p["timeZone"] as string) : undefined,
        attendees: Array.isArray(p["attendees"])
          ? (p["attendees"] as string[])
          : undefined,
      },
    };
  }

  return err({
    code: "ACT_KIND_UNSUPPORTED",
    message: `No connector mapping for actionType '${args.actionType}'.`,
    statusHint: 400,
  });
}

/**
 * Build the live ConnectorActPort bound to a Prisma client. Resolves the
 * provider account, builds the F5 connectors, maps the payload, and acts.
 */
export function createConnectorActPort(prisma: PrismaClient): ConnectorActPort {
  return {
    async act(input): Promise<AppResult<ActResult>> {
      // Resolve the brain-side Connection to learn its connector type, then the
      // workspace's READY ProviderAccount for the matching provider.
      const connection = await prisma.connection.findFirst({
        where: { id: input.connectionId, workspaceId: input.workspaceId },
        select: { id: true, connectorType: { select: { key: true } } },
      });
      if (!connection) {
        return err({
          code: "ACT_NOT_WIRED",
          message: "Connection not found for this workspace.",
          statusHint: 404,
        });
      }

      const account = await prisma.providerAccount.findFirst({
        where: { workspaceId: input.workspaceId, status: "READY" },
        select: { id: true },
        orderBy: { createdAt: "desc" },
      });
      if (!account) {
        return err({
          code: "ACT_NOT_WIRED",
          message: "No READY provider account to execute the action.",
          statusHint: 412,
        });
      }

      const connectorAction = toConnectorAction({
        workspaceId: input.workspaceId,
        providerAccountId: account.id,
        actionType: input.actionType,
        payload: input.payload,
      });
      if (!connectorAction.ok) return connectorAction;

      const built = await buildServerConnectors({
        workspaceId: input.workspaceId,
        providerAccountId: account.id,
      });
      if (!built.ok) return built;

      const connector =
        connectorAction.data.kind === "email.send"
          ? built.data.gmail
          : built.data.calendar;

      const acted = await connector.act(connectorAction.data);
      if (!acted.ok) return acted;

      return {
        ok: true,
        data: {
          outcome: acted.data.status === "SUBMITTED" ? "SUCCESS" : "FAILED",
          externalEntityId: acted.data.externalId ?? null,
        },
      };
    },
  };
}
