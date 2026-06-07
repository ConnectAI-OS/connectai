// M5 consent management: list + revoke the agents a workspace has connected.
//
// Makes the consent screen's "revoke at any time" promise actionable and backs
// the M6 in-app surface. Revoking sets McpConsent.revokedAt AND revokes the
// client's refresh tokens, so the M4 consent-active gate cuts off the client's
// next token immediately. These are Firebase-authed app routes (req.auth), NOT
// the MCP-protocol surface; they live under /connected-agents (allow-listed from
// the entitlement gate so a lapsed owner can still revoke). No em dashes
// (CLAUDE.md).

import type { FastifyInstance, FastifyReply } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../../constants.js";

export interface ConnectedAgent {
  clientId: string;
  clientName: string | null;
  scope: string;
  createdAt: Date;
  revokedAt: Date | null;
}

/** List the workspace's MCP consents (with the client's display name). */
export async function listConsents(prisma: PrismaClient, workspaceId: string): Promise<ConnectedAgent[]> {
  const consents = await prisma.mcpConsent.findMany({
    where: { workspaceId },
    select: { clientId: true, scope: true, createdAt: true, revokedAt: true },
    orderBy: { createdAt: "desc" },
  });
  const clients = await prisma.mcpOAuthClient.findMany({
    where: { clientId: { in: consents.map((c) => c.clientId) } },
    select: { clientId: true, clientName: true },
  });
  const nameById = new Map(clients.map((c) => [c.clientId, c.clientName]));
  return consents.map((c) => ({
    clientId: c.clientId,
    clientName: nameById.get(c.clientId) ?? null,
    scope: c.scope,
    createdAt: c.createdAt,
    revokedAt: c.revokedAt,
  }));
}

/**
 * Revoke a workspace's consent for a client: tombstone the consent AND revoke the
 * client's refresh tokens, so the M4 consent-active gate denies the next token.
 * WORKSPACE-scoped (not per-user) so the owner governs every connected agent they
 * see in listConsents (which is also workspace-scoped); the two surfaces agree, so
 * a revoke the owner can see is a revoke that actually fires. Returns the number
 * of consents revoked (0 if there was nothing active for that client).
 */
export async function revokeConsent(
  prisma: PrismaClient,
  workspaceId: string,
  clientId: string,
  nowMs?: number,
): Promise<number> {
  const now = new Date(nowMs ?? Date.now());
  const consent = await prisma.mcpConsent.updateMany({
    where: { workspaceId, clientId, revokedAt: null },
    data: { revokedAt: now },
  });
  await prisma.mcpRefreshToken.updateMany({
    where: { workspaceId, clientId, revokedAt: null },
    data: { revokedAt: now },
  });
  return consent.count;
}

export function registerConnectedAgentsRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  const unauthorized = (reply: FastifyReply): void => {
    void reply
      .code(STATUS.unauthorized)
      .send({ ok: false, error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized } });
  };

  // GET /connected-agents: the workspace's connected agents (authRequired:true).
  app.get("/connected-agents", async (request, reply) => {
    // request.auth is guaranteed by the authRequired-default auth hook; this
    // narrows the optional type (the hook owns the real 401).
    const workspaceId = request.auth?.workspaceId;
    if (!workspaceId) return unauthorized(reply);
    const agents = await listConsents(prisma, workspaceId);
    void reply.send({ ok: true, data: { agents } });
  });

  // POST /connected-agents/:clientId/revoke: revoke a client + its refresh tokens.
  app.post<{ Params: { clientId: string } }>("/connected-agents/:clientId/revoke", async (request, reply) => {
    const workspaceId = request.auth?.workspaceId;
    if (!workspaceId) return unauthorized(reply);
    const revoked = await revokeConsent(prisma, workspaceId, request.params.clientId);
    void reply.send({ ok: true, data: { revoked: revoked > 0 } });
  });
}
