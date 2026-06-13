// CON-34 PR3 (CON-50): the self-host license WRITE gate, wired to the live request
// path as a Fastify onRequest hook. This is the self-host analogue of the (dormant)
// Stripe `createEntitlementHook`, and the two are MUTUALLY EXCLUSIVE: only one is
// registered per deployment mode (gate.ts is the single anti-double-gate switch).
// `licenseGuard` is registered IFF resolveDeploymentMode() === "selfhost"; in cloud
// the Stripe path governs and this hook is never added (apps/api/src/index.ts).
//
// THE LOAD-BEARING GUARANTEE (design §5; state.ts "reads: allow" is structural):
// reads are NEVER gated, in any license state. The brain keeps answering queries
// (query.ts / brain.ts / mcp/*) even when fully lapsed. This hook only ever blocks
// the creation of NEW writes; it short-circuits to done() for every non-write
// request, so a read pays ZERO license cost (no DB read on the hot query path).
//
// Write surface gated here: the connection-create routes (POST /connections/*). A
// new connection is the API write boundary that seeds ingest (it enqueues a
// cold-start sync); blocking it in DEGRADED / UNLICENSED / FROZEN / over-limit is
// what makes a lapsed instance read-only without going dark. The OAuth callback
// (oauth/[provider]/callback) is ALSO a connection-create boundary but is gated at
// its own handler (a graceful redirect with a `license_blocked` status reads better
// than a dead-end 403 on a browser redirect surface); it shares the same pure
// decision via the license-gate service. The loop-svc ingest/synthesis writes are
// the second enforcement point (license-gate.ts there).
//
// Surfacing: the evaluated decision is decorated onto `request.licenseWrite` so the
// handler + structured logs can read the state without re-evaluating. The clock
// high-water-mark is bumped best-effort on this (infrequent) boundary so the
// rollback defence advances even on an instance whose operator never opens the
// console (the loop tick advances it too).

import type {
  FastifyReply,
  FastifyRequest,
  HookHandlerDoneFunction,
} from "fastify";
import {
  bumpClockHighWaterMark,
  type PrismaClient,
} from "@connectai/database";
import {
  evaluateConnectionCreateLicense,
  type LicenseWriteDecision,
} from "../application/services/license/license-gate.js";
import { STATUS } from "../constants.js";

declare module "fastify" {
  interface FastifyRequest {
    /**
     * The evaluated self-host license write decision, set by `licenseGuard` on
     * connection-create boundaries. Undefined on read requests and in cloud mode
     * (the hook is not registered / short-circuits). Reads MUST NOT gate on this.
     */
    licenseWrite?: LicenseWriteDecision;
  }
}

/** The error envelope code for a license-blocked write (matches the inline gate). */
export const LICENSE_WRITES_BLOCKED_CODE = "LICENSE_WRITES_BLOCKED";

/**
 * True iff the request is a connection-create WRITE boundary that this hook gates.
 * POST under /connections (the paste-key + future connector activation routes). A
 * generic match (not an allow-list of provider slugs) is deliberate: a newly added
 * `POST /connections/<x>` connector is gated the moment it ships, with no per-route
 * wiring to forget. GET /connections (list) and DELETE /connections/:provider
 * (disconnect) are NOT writes that create ingest, so they are never gated.
 */
function isConnectionCreatePath(method: string, path: string): boolean {
  if (method !== "POST") return false;
  return path === "/connections" || path.startsWith("/connections/");
}

export function createLicenseGuardHook(prisma: PrismaClient) {
  return function licenseGuard(
    request: FastifyRequest,
    reply: FastifyReply,
    done: HookHandlerDoneFunction,
  ): void {
    // Strip the query string before matching.
    const path = request.url.split("?")[0] ?? request.url;

    // Everything that is not a gated connection-create write passes untouched:
    // reads (query/brain/mcp), CORS preflight, list/disconnect, auth, health, etc.
    // Reads are never gated and pay no license cost (no DB read here).
    if (request.method === "OPTIONS" || !isConnectionCreatePath(request.method, path)) {
      done();
      return;
    }

    evaluateConnectionCreateLicense(prisma)
      .then((decision) => {
        // Surface the evaluated state on the request for the handler + logs.
        request.licenseWrite = decision;

        // Best-effort advance the monotonic clock high-water-mark on this
        // (infrequent) write boundary. Never blocks the request: a persist failure
        // must not 500 a connect attempt, and the loop tick advances it too.
        void bumpClockHighWaterMark(prisma).catch(() => {});

        if (decision.allowed) {
          done();
          return;
        }

        request.log.warn(
          { path, reason: decision.reason },
          "licenseGuard blocked connection-create: self-host license does not permit new writes",
        );
        void reply.code(STATUS.forbidden).send({
          ok: false,
          error: {
            code: LICENSE_WRITES_BLOCKED_CODE,
            message:
              decision.message ??
              "New connections are paused: import a valid self-host license. Existing data and queries keep working.",
          },
        });
      })
      .catch((err: unknown) => {
        // Fail CLOSED on an unexpected evaluation error at a write boundary: a
        // broken license read must not silently allow a new write on a commercial
        // instance. Reads are unaffected (they never reach this hook).
        request.log.error({ path, err }, "licenseGuard evaluation failed; blocking write (fail-closed)");
        void reply.code(STATUS.forbidden).send({
          ok: false,
          error: {
            code: LICENSE_WRITES_BLOCKED_CODE,
            message: "Could not verify the self-host license. New connections are paused; existing data and queries keep working.",
          },
        });
      });
  };
}
