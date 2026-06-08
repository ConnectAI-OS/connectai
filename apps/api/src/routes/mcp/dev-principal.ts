// M1 dev-token principal resolution for the remote MCP server.
//
// M1 ships the read-only MCP surface behind a STATIC dev bearer so the transport,
// tool wiring, and recall path can be proven end to end before the OAuth 2.1
// authorization server lands in M2. This token is a backdoor (a static shared
// secret that maps straight to a workspace), so it is gated fail-closed exactly
// like the COBRAIN_DEV_STUB_ACT dev backdoor:
//   - it resolves ONLY when isNonProdEnv() is true (NODE_ENV exactly
//     'development' or 'test'); every other environment treats it as absent;
//   - index.ts additionally REFUSES TO BOOT if MCP_DEV_TOKEN is set outside a dev
//     environment (assertNoBackdoorEnvInProd), so it can never silently ship.
// In production this resolver always returns null; the real principal comes from
// the M2 OAuth-minted, workspace-scoped JWT.
//
// The token is compared in constant time so a timing side channel cannot probe it
// (cheap insurance even for a dev-only secret). The dev workspace is named by
// MCP_DEV_WORKSPACE_ID; its owner user supplies the userId the AppContext + the
// tool-bus run context need (SR-1: the workspace is bound here, server-side, and
// is never a model/tool argument). No em dashes (CLAUDE.md).

import { timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@connectai/database";
import { isNonProdEnv } from "../../lib/env-mode.js";

export interface McpPrincipal {
  userId: string;
  workspaceId: string;
  /** The OAuth client this principal authenticated as (M4 audit). "dev-token" for the M1 path. */
  clientId?: string;
}

/** Constant-time compare of equal-length tokens (length guard first). */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  // timingSafeEqual requires equal-length buffers (it throws otherwise), so guard
  // length first. The token length is not a useful oracle here, and the byte
  // comparison itself stays constant-time.
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Resolve the M1 static dev bearer to a workspace-scoped principal, or null.
 *
 * Returns null (no principal, the caller must 401) unless ALL hold:
 *   - this is a recognized non-production environment (isNonProdEnv());
 *   - MCP_DEV_TOKEN is configured AND equals the presented bearer (constant-time);
 *   - MCP_DEV_WORKSPACE_ID is configured AND names an existing workspace that has
 *     at least one user (its owner), whose id becomes the principal userId.
 */
export async function resolveDevPrincipal(
  prisma: PrismaClient,
  bearer: string | undefined,
): Promise<McpPrincipal | null> {
  if (!isNonProdEnv()) return null;
  const expected = process.env["MCP_DEV_TOKEN"];
  if (!expected) return null;
  if (!bearer || !safeEqual(bearer, expected)) return null;

  const workspaceId = process.env["MCP_DEV_WORKSPACE_ID"];
  if (!workspaceId) return null;

  // Prefer the OWNER (1 user = 1 workspace today, but be explicit). The lookup
  // runs with no ALS workspace context; the pre-auth User read is exempt from the
  // tenant backstop the same way the auth hook's resolveAuth lookup is.
  const user = await prisma.user.findFirst({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!user) return null;

  return { userId: user.id, workspaceId, clientId: "dev-token" };
}
