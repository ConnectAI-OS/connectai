// M6 Personal Access Tokens: the auth fallback for clients that cannot do the
// OAuth dance (CLIs, custom agents). User-issued, workspace-scoped, revocable,
// stored HASHED (never plaintext, shown once at mint). Validated by the SAME RS
// verifier path as the OAuth JWT (resolveMcpPrincipal tries the PAT after the
// JWT). The management routes are Firebase-authed app routes under /access-tokens.
// No em dashes (CLAUDE.md).

import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { isWorkspaceEntitled, type Prisma, type PrismaClient } from "@connectai/database";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../../constants.js";
import { MCP_SCOPE } from "./tokens.js";
import { replyUnauthorized } from "./app-reply.js";
import type { McpPrincipal } from "../dev-principal.js";

const PAT_PREFIX = "cmcp_";

/** Per-(workspace, user) cap on simultaneously-active PATs (anti-flooding). */
export const MAX_ACTIVE_PATS = 20;

/** Thrown by mintPat when the active-PAT cap for the (workspace, user) is hit. */
export class PatLimitError extends Error {
  constructor() {
    super(`Active token limit reached (max ${MAX_ACTIVE_PATS}). Revoke an existing token first.`);
    this.name = "PatLimitError";
  }
}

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

/** Maximum user-selectable PAT lifetime (days). null ttl => never expires. */
export const MAX_TTL_DAYS = 365;
const DAY_MS = 86_400_000;

export interface MintPatParams {
  workspaceId: string;
  userId: string;
  label: string;
  scope?: string;
  /** Optional lifetime in days (1..MAX_TTL_DAYS). null/undefined => never expires. */
  ttlDays?: number | null;
}

/** Prisma `where` matching the tokens that count as ACTIVE: not revoked, not expired. */
function activeWhere(workspaceId: string, userId: string, now: Date): Prisma.McpAccessTokenWhereInput {
  return {
    workspaceId,
    userId,
    revokedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };
}

/**
 * Mint a PAT: persist its hash, return the plaintext ONCE (never stored).
 * Enforces a per-(workspace, user) active-token cap so a single owner cannot
 * flood the table with unbounded long-lived bearers. Throws PatLimitError when
 * the cap is reached (revoked AND expired tokens do not count). An optional
 * ttlDays sets a finite expiry; null/undefined mints a never-expiring token.
 */
export async function mintPat(prisma: PrismaClient, params: MintPatParams): Promise<{ id: string; token: string }> {
  const now = new Date();
  // Best-effort under concurrency: count-then-create is non-atomic, so N
  // simultaneous mints by one owner could momentarily exceed MAX_ACTIVE_PATS. The
  // cap is anti-flooding hygiene (not an authz boundary), and a single human owner
  // does not race themselves, so a transaction / partial-unique constraint is not
  // worth it here. Treat the cap as soft, not a hard invariant.
  const active = await prisma.mcpAccessToken.count({ where: activeWhere(params.workspaceId, params.userId, now) });
  if (active >= MAX_ACTIVE_PATS) throw new PatLimitError();
  const expiresAt = params.ttlDays != null ? new Date(now.getTime() + params.ttlDays * DAY_MS) : null;
  const token = generatePat();
  const row = await prisma.mcpAccessToken.create({
    data: {
      tokenHash: hashPat(token),
      workspaceId: params.workspaceId,
      userId: params.userId,
      label: params.label,
      scope: params.scope ?? MCP_SCOPE,
      expiresAt,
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
  // Expired tokens are denied exactly like revoked ones (the finite-TTL guarantee).
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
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
  /** Expiry instant, or null for a never-expiring token. */
  expiresAt: Date | null;
  /** How many MCP reads this PAT has made (from McpAccessLog, clientId pat:<id>). */
  readCount: number;
}

export async function listPats(prisma: PrismaClient, workspaceId: string, userId: string): Promise<PatSummary[]> {
  const rows = await prisma.mcpAccessToken.findMany({
    where: { workspaceId, userId },
    select: { id: true, label: true, lastUsedAt: true, createdAt: true, revokedAt: true, expiresAt: true },
    orderBy: { createdAt: "desc" },
  });
  // Enrich with read activity from the M4 audit log so a PAT's egress is visible
  // on the status surface (not just the best-effort lastUsedAt stamp, which can
  // silently fail). A PAT logs under clientId `pat:<id>`; the audit-derived
  // lastUsedAt also backstops a stamp that failed to write.
  const clientIds = rows.map((r) => `pat:${r.id}`);
  const usage =
    clientIds.length === 0
      ? []
      : await prisma.mcpAccessLog.groupBy({
          by: ["clientId"],
          where: { workspaceId, clientId: { in: clientIds } },
          _count: { _all: true },
          _max: { occurredAt: true },
        });
  const usageById = new Map(usage.map((u) => [u.clientId, u]));
  return rows.map((r) => {
    const u = usageById.get(`pat:${r.id}`);
    return { ...r, lastUsedAt: r.lastUsedAt ?? u?._max.occurredAt ?? null, readCount: u?._count._all ?? 0 };
  });
}

/**
 * Revoke a PAT. Scoped to (id, workspaceId, userId): a PAT is a PERSONAL token, so
 * its owner revokes it, matching listPats' (workspaceId, userId) scope. (The
 * separate connected-agents revoke is workspace-scoped because the owner governs
 * every OAuth agent; PATs are per-user, so the two surfaces differ on purpose.)
 */
export async function revokePat(prisma: PrismaClient, workspaceId: string, userId: string, id: string): Promise<boolean> {
  const r = await prisma.mcpAccessToken.updateMany({
    where: { id, workspaceId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return r.count > 0;
}

const MAX_LABEL = 80;

export function registerAccessTokenRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  // GET /access-tokens: list the user's PATs (never the token plaintext/hash).
  app.get("/access-tokens", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return replyUnauthorized(reply);
    const tokens = await listPats(prisma, auth.workspaceId, auth.userId);
    void reply.send({ ok: true, data: { tokens } });
  });

  // POST /access-tokens { label, ttlDays? }: mint a PAT, return the plaintext ONCE.
  app.post<{ Body: { label?: unknown; ttlDays?: unknown } }>("/access-tokens", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return replyUnauthorized(reply);
    // The /access-tokens prefix is allow-listed from the global entitlement gate so
    // a lapsed owner can still LIST and REVOKE their tokens. Minting a NEW long-lived
    // credential is gated here, consistent with the /mcp read path (a lapsed
    // workspace cannot use a PAT, so it should not be able to create one either).
    // The web connect page is itself behind RequireSubscription, so the only way to
    // reach this 403 from the SPA is a mid-session lapse, where the shared
    // subscription_required handler routes the owner to /billing (the intended
    // belt-and-suspenders paywall behavior, not a dead-end). Direct API callers get
    // a clean 403 they can act on.
    if (!(await isWorkspaceEntitled(prisma, auth.workspaceId))) {
      void reply
        .code(STATUS.forbidden)
        .send({ ok: false, error: { code: ERROR_CODE.subscriptionRequired, message: ERROR_MESSAGE.subscriptionRequired } });
      return;
    }
    const raw = (request.body ?? {}) as { label?: unknown; ttlDays?: unknown };
    const label = typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_LABEL) : "";
    if (!label) {
      void reply
        .code(STATUS.badRequest)
        .send({ ok: false, error: { code: ERROR_CODE.validationFailed, message: "label is required" } });
      return;
    }
    // ttlDays: optional finite lifetime. Absent/null => never expires; otherwise an
    // integer in [1, MAX_TTL_DAYS]. Anything else is a client error.
    let ttlDays: number | null = null;
    if (raw.ttlDays != null) {
      if (typeof raw.ttlDays !== "number" || !Number.isInteger(raw.ttlDays) || raw.ttlDays < 1 || raw.ttlDays > MAX_TTL_DAYS) {
        void reply.code(STATUS.badRequest).send({
          ok: false,
          error: { code: ERROR_CODE.validationFailed, message: `ttlDays must be an integer between 1 and ${MAX_TTL_DAYS}` },
        });
        return;
      }
      ttlDays = raw.ttlDays;
    }
    try {
      const { id, token } = await mintPat(prisma, { workspaceId: auth.workspaceId, userId: auth.userId, label, ttlDays });
      void reply.code(201).send({ ok: true, data: { id, label, token } });
    } catch (e) {
      if (e instanceof PatLimitError) {
        void reply
          .code(STATUS.tooManyRequests)
          .send({ ok: false, error: { code: ERROR_CODE.rateLimited, message: e.message } });
        return;
      }
      throw e;
    }
  });

  // POST /access-tokens/:id/revoke
  app.post<{ Params: { id: string } }>("/access-tokens/:id/revoke", async (request, reply) => {
    const auth = request.auth;
    if (!auth) return replyUnauthorized(reply);
    const revoked = await revokePat(prisma, auth.workspaceId, auth.userId, request.params.id);
    void reply.send({ ok: true, data: { revoked } });
  });
}
