// Fastify onRequest hard gate (billing enforcement point 1 of 2; the other is the
// loop-svc ingest/synthesis gate). Blocks every core route for a workspace that
// is not entitled (no active/trialing subscription), while leaving the paths an
// unpaid or brand-new workspace needs to reach OPEN so it can actually pay.
//
// Registration: this hook MUST be added AFTER createAuthHook. The auth hook
// resolves { userId, workspaceId } onto request.auth and runs the continuation
// inside runWithWorkspace(...), so by the time this hook runs request.auth is
// populated and the isWorkspaceEntitled read observes the tenant ALS context.
//
// Always-open paths (reachable when unentitled):
//   /health  - liveness (also authRequired:false; no workspace to check)
//   /auth/*  - establish / clear a session (so the owner can log in to pay)
//   /billing/* - checkout, portal, status, AND the Stripe webhook (which is
//                authRequired:false and has no request.auth)
//   /oauth/* - connect flow; harmless before paying and the paywall still blocks
//              every core data route, so leaving it open lets a lapsed user
//              reconnect a source without being trapped.
//   /mcp     - the remote MCP endpoint. It carries no Firebase request.auth (it
//              authenticates its own bearer), so it would pass the gate anyway;
//              allowlisting it is explicit and documents that entitlement is
//              re-applied INSIDE the MCP handler against the token's workspace (M4).

import type {
  FastifyReply,
  FastifyRequest,
  HookHandlerDoneFunction,
} from "fastify";
import type { PrismaClient } from "@connectai/database";
import { isWorkspaceEntitled } from "@connectai/database";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";

// Path prefixes that bypass the gate. A path matches a prefix P iff it equals P
// or sits under P/ (so "/billing" and "/billing/webhook" both match "/billing",
// but a hypothetical "/billingX" does not).
const OPEN_PREFIXES = ["/health", "/auth", "/billing", "/oauth", "/mcp", "/.well-known", "/connected-agents", "/access-tokens"] as const;

function isOpenPath(path: string): boolean {
  return OPEN_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

export function createEntitlementHook(prisma: PrismaClient) {
  return function entitlementHook(
    request: FastifyRequest,
    reply: FastifyReply,
    done: HookHandlerDoneFunction,
  ): void {
    // Strip the query string before matching.
    const path = request.url.split("?")[0] ?? request.url;

    // CORS preflight and always-open paths skip the gate.
    if (request.method === "OPTIONS" || isOpenPath(path)) {
      done();
      return;
    }

    // No authenticated workspace: nothing to gate here. If the route required
    // auth, the auth hook already sent a 401 and we never run; if it did not,
    // there is no tenant to evaluate and we let it through.
    const workspaceId = request.auth?.workspaceId;
    if (!workspaceId) {
      done();
      return;
    }

    isWorkspaceEntitled(prisma, workspaceId)
      .then((entitled) => {
        if (entitled) {
          done();
          return;
        }
        void reply.code(STATUS.forbidden).send({
          ok: false,
          error: {
            code: ERROR_CODE.subscriptionRequired,
            message: ERROR_MESSAGE.subscriptionRequired,
          },
        });
      })
      .catch(() => {
        void reply.code(STATUS.internal).send({
          ok: false,
          error: { code: ERROR_CODE.internal, message: ERROR_MESSAGE.internal },
        });
      });
  };
}
