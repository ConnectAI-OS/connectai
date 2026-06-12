// The hardened first-admin BOOTSTRAP surface (S2 TASK-3 + TASK-16, ADR-5). It replaces hand-running
// createLocalAdmin: a guarded, one-time provisioning endpoint for AUTH_MODE=local self-host.
//
//   POST /bootstrap/setup  (authRequired:false): provision the first operator. Hard-stops, ALL
//     independent and checked CHEAPEST-FIRST so an expensive path is never reached on a closed
//     surface:
//       (a) resolveAuthMode() !== "local"          -> 404 (firebase/oidc never expose bootstrap)
//       (b) an operator already exists (user count) -> 410 Gone "already configured" (the
//           tamper-evident latch: existence of a User row, NOT a resettable boolean; deleting a
//           flag cannot re-open this, you would have to delete the operator)
//       (c) too many token attempts                 -> 429 (token brute-force throttle)
//       (d) token mismatch                          -> 401 generic (no detail leak)
//       On success: createLocalAdmin(...) then consumeSetupToken() (delete from vault, single-use),
//       returns 200 { ok:true }.
//
//   GET /bootstrap/status (authRequired:false): { configured, authMode }. NO secrets, NO token. The
//     S7 wizard reads it to decide whether to show setup.
//
// SECURITY (SEC-gated, ADR-5 contract):
//   - The "already configured" latch (b) is checked BEFORE the token compare and BEFORE argon2, so
//     a configured instance does zero expensive work and the surface cannot be brute-forced after
//     setup.
//   - The token is high-entropy, constant-time compared (setup-token.ts), consumed on success, and
//     never logged here.
//   - No localhost/network-position assumption: the gate is token + state only.
//   - Migrations are NOT run here (TASK-17's locked boot owns that); the user.count() query assumes
//     a migrated schema and proves the table exists.
//
// Disabled outside local mode: in firebase/oidc both routes return 404, so a cloud instance never
// exposes a bootstrap surface.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { resolveAuthMode } from "../auth/auth-mode.js";
import { createLocalAdmin, AlreadyConfiguredError } from "../auth/local-provider.js";
import { verifySetupToken, consumeSetupToken } from "../auth/setup-token.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";

// Bound email/password identically to local-login (sec hygiene + argon2 DoS amplifier guard): an
// unbounded password would push ~1MB through createLocalAdmin's argon2 hash per request.
const SetupBodySchema = z.object({
  token: z.string().min(1).max(512),
  email: z.string().min(1).max(320),
  password: z.string().min(8).max(1024),
  workspaceName: z.string().trim().max(120).optional(),
});

// createLocalAdmin requires workspaceName; default it when the body omits it.
const DEFAULT_WORKSPACE_NAME = "My Workspace";

// Per-token attempt throttle. There is one setup token, so a single shared bucket suffices (no
// per-key dimension). A sliding window of recent FAILED token attempts; once it reaches MAX_FAILURES
// within WINDOW_MS, setup is throttled (429) until the window slides. Best-effort and per-process
// (mirrors local-login's documented caveat); a configured instance hits the 410 latch long before
// this matters, so this only guards the pre-config window.
//
// sec-4 (acknowledged, no behavior change): this global per-process bucket is LOG-NOISE DAMPENING,
// not the brute-force control. The real defense is the token's 32 bytes of entropy (setup-token.ts):
// it is computationally infeasible to guess within ANY number of attempts, so the throttle only
// curbs failed-attempt log spam. A pre-config attacker CAN trip it to self-DoS the setup surface, but
// that window is bounded (it closes the instant the legitimate operator completes setup and the 410
// latch engages), and a self-host operator hitting their own box is not a meaningful adversary. Left
// in deliberately; the entropy is what stops a real brute force.
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const THROTTLE_BUCKET = "setup";
const failures = new Map<string, number[]>();

let nowFn: () => number = Date.now;

function recentFailures(now: number): number[] {
  const arr = (failures.get(THROTTLE_BUCKET) ?? []).filter((t) => now - t < WINDOW_MS);
  failures.set(THROTTLE_BUCKET, arr);
  return arr;
}

function recordFailure(now: number): void {
  recentFailures(now).push(now);
}

// Test-only: clear the throttle + restore the clock. Never called in production.
export function __resetBootstrapThrottleForTest(): void {
  failures.clear();
  nowFn = Date.now;
}

// Test-only: install a deterministic clock for the throttle window. Never called in production.
export function __setBootstrapNowForTest(fn: () => number): void {
  nowFn = fn;
}

export function registerBootstrapRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.route({
    method: "GET",
    url: "/bootstrap/status",
    config: { authRequired: false },
    handler: async (_request, reply) => {
      const authMode = resolveAuthMode();
      // Outside local mode there is no self-host bootstrap concept; 404 keeps the surface invisible.
      if (authMode !== "local") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }
      const configured = (await prisma.user.count()) > 0;
      return reply.code(STATUS.ok).send({
        ok: true,
        data: { configured, authMode },
      });
    },
  });

  app.route({
    method: "POST",
    url: "/bootstrap/setup",
    config: { authRequired: false },
    handler: async (request, reply) => {
      // (a) Disabled outside local mode.
      if (resolveAuthMode() !== "local") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }

      // (b) The tamper-evident latch, checked BEFORE parsing/verifying anything expensive: if ANY
      // user exists the instance is already configured and the surface is permanently closed (410).
      // This is the existence of a User row, not a resettable boolean.
      const operatorExists = (await prisma.user.count()) > 0;
      if (operatorExists) {
        return reply.code(STATUS.gone).send({
          ok: false,
          error: { code: ERROR_CODE.gone, message: ERROR_MESSAGE.gone },
        });
      }

      const parsed = SetupBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: ERROR_MESSAGE.validationFailed,
            details: parsed.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
        });
      }

      const now = nowFn();
      // (c) Throttle token attempts BEFORE the (cheap but non-trivial) constant-time compare.
      if (recentFailures(now).length >= MAX_FAILURES) {
        return reply.code(STATUS.tooManyRequests).send({
          ok: false,
          error: { code: ERROR_CODE.rateLimited, message: ERROR_MESSAGE.rateLimited },
        });
      }

      // (d) Constant-time token check. A mismatch is a generic 401 (no detail leak) + a throttle hit.
      const tokenOk = await verifySetupToken(parsed.data.token);
      if (!tokenOk) {
        recordFailure(now);
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized },
        });
      }

      // Provision the first admin (Workspace + OWNER User + LocalCredential, atomic). sec-1:
      // requireFirstOperator serializes concurrent valid-token setups behind a transaction advisory
      // lock + in-txn re-check, so exactly ONE wins and the rest see AlreadyConfiguredError (-> 410).
      // Without this, two concurrent valid-token posts could each pass the pre-txn latch above (the
      // TOCTOU window) and create a SECOND operator (User.email is not unique; authSubjectId is fresh
      // per call), so the count()==0 check and the provision must be atomic, not separate.
      try {
        await createLocalAdmin(prisma, {
          email: parsed.data.email,
          password: parsed.data.password,
          workspaceName: parsed.data.workspaceName ?? DEFAULT_WORKSPACE_NAME,
          requireFirstOperator: true,
        });
      } catch (err) {
        // The serialized race-loser: another concurrent setup committed the first operator while this
        // one waited on the advisory lock. Map to the same 410 as the pre-txn latch (already
        // configured), NOT a 500: this is the expected, correct outcome of two simultaneous setups.
        if (err instanceof AlreadyConfiguredError) {
          return reply.code(STATUS.gone).send({
            ok: false,
            error: { code: ERROR_CODE.gone, message: ERROR_MESSAGE.gone },
          });
        }
        throw err;
      }

      // Consume the token (delete from vault) so it is single-use. cor-1 / cor-2 / sec-3: this is a
      // POST-COMMIT cleanup, so it must NEVER turn a successful provision into a 500. The
      // authoritative single-use guard is the now-atomic User-row latch (sec-1), not the vault delete;
      // a real Infisical deleteSecret on a missing key (e.g. the SETUP_TOKEN env-override path, which
      // never vaulted a token) would otherwise throw and 500 a committed, successful setup. Best-effort
      // + logged: the operator already exists, so the surface is closed regardless of this cleanup.
      try {
        await consumeSetupToken();
      } catch (err) {
        request.log.warn({ err }, "bootstrap: setup-token cleanup failed (non-fatal; latch is authoritative)");
      }

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
