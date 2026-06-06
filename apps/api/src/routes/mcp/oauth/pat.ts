// M6 Personal Access Tokens: the auth fallback for clients that cannot do the
// OAuth dance (CLIs, custom agents). User-issued, workspace-scoped, revocable,
// stored HASHED (never plaintext, shown once at mint). Validated by the SAME RS
// verifier path as the OAuth JWT (resolveMcpPrincipal tries the PAT after the
// JWT). The management routes are Firebase-authed app routes under /access-tokens.
// No em dashes (CLAUDE.md).

import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../../constants.js";
import { MCP_SCOPE } from "./tokens.js";
import type { McpPrincipal } from "../dev-principal.js";

const PAT_PREFIX = "cmcp_";

function hashPat(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generatePat(): string {
  return `${PAT_PREFIX}${randomBytes(24).toString("base64url")}`;
}

/** A PAT bearer is recognizable by its prefix (so we only hash-lookup real PATs). */
export function looksLikePat(token: string): boolean {
  return token.startsWith(PAT_PREFIX);
}

export interface MintPatParams {
  workspaceId: string;
  userId: string;
  label: string;
  scope?: string;
}

/** Mint a PAT: persist its hash, return the plaintext ONCE (never stored). */
export async function mintPat(prisma: PrismaClient, params: MintPatParams): Promise<{ id: string; token: string }> {
  const token = generatePat();
  const row = await prisma.mcpAccessToken.create({
    data: {
      tokenHash: hashPat(token),
      workspaceId: params.workspaceId,
      userId: params.userId,
      label: params.label,
      scope: params.scope ?? MCP_SCOPE,
    },
    select: { id: true },
  });
  return { id: row.id, token };
}

/** Resolve a PAT bearer to a workspace-scoped principal (or null). */
export async function resolvePatPrincipal(prisma: PrismaClient, bearer: string): Promise<McpPrincipal | null> {
  if (!looksLikePat(bearer)) return null;
  const row = await prisma.mcpAccessToken.findUnique({ where: { tokenHash: hashPat(bearer) } });
  if (!row || row.revokedAt) return null;
  // Best-effort last-used stamp (never fail the request on this write).
  await prisma.mcpAccessToken
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch(() => undefined);
  return { userId: row.userId, workspaceId: row.workspaceId, clientId: `pat:${row.id}` };
}

export interface PatSummary {
  id: string;
  label: string;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

export async function listPats(prisma: PrismaClient, workspaceId: string, userId: string): Promise<PatSummary[]> {
  return prisma.mcpAccessToken.findMany({
    where: { workspaceId, userId },
    select: { id: true, label: true, lastUsedAt: true, createdAt: true, revokedAt: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function revokePat(prisma: PrismaClient, workspaceId: string, id: string): Promise<boolean> {
  const r = await prisma.mcpAccessToken.updateMany({
    where: { id, workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return r.count > 0;
}

const MAX_LABEL = 80;

export function registerAccessTokenRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  const unauthorized = (reply: FastifyReply): void => {
    void reply
      .code(STATUS.unauthorized)
      .send({ ok: false, error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized } });
  };

  // GET /access-tokens: list the user's PATs (never the token plaintext/hash).
  app.get("/access-tokens", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return unauthorized(reply);
    const tokens = await listPats(prisma, auth.workspaceId, auth.userId);
    void reply.send({ ok: true, data: { tokens } });
  });

  // POST /access-tokens { label }: mint a PAT, return the plaintext ONCE.
  app.post<{ Body: { label?: unknown } }>("/access-tokens", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return unauthorized(reply);
    const raw = (request.body ?? {}) as { label?: unknown };
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_LABEL) : "";
    if (!label) {
      void reply.code(STATUS.badRequest).send({ ok: false, error: { code: "validation_failed", message: "label is required" } });
      return;
    }
    const { id, token } = await mintPat(prisma, { workspaceId: auth.workspaceId, userId: auth.userId, label });
    void reply.code(201).send({ ok: true, data: { id, label, token } });
  });

  // POST /access-tokens/:id/revoke
  app.post<{ Params: { id: string } }>("/access-tokens/:id/revoke", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return unauthorized(reply);
    const revoked = await revokePat(prisma, auth.workspaceId, request.params.id);
    void reply.send({ ok: true, data: { revoked } });
  });
}
