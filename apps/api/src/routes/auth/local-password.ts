// POST /auth/local/password. The self-host (AUTH_MODE=local) admin PASSWORD CHANGE: the day-2
// "config is not write-once" runtime proof (S9 / TASK-21). An authenticated operator supplies their
// current password + a new password; on success the LocalCredential.passwordHash is rewritten, so
// the next login uses the new password with NO rebuild / redeploy.
//
// Pattern-matched to local-login.ts: raw Fastify route on the instance, zod body, the
// ERROR_CODE/ERROR_MESSAGE/STATUS envelope, the SAME current-password bounds (max 1024) + new
// password min 8 (matching the bootstrap SetupBodySchema), and a per-user sliding-window throttle
// against current-password brute force.
//
// AUTH: this is authRequired in spirit (the operator must be logged in) but registered
// authRequired:false so the MODE guard can return 404 in firebase/oidc BEFORE auth (a cloud instance
// must reveal nothing, exactly like /auth/session and /auth/local/login). Inside the handler we
// resolve the session ourselves via resolveAuth, applying the SAME local-mode same-origin
// cookie-mutation CSRF gate the onRequest hook applies (the console is cookie-only, so a mutating
// POST needs an allowlisted Origin). No valid session -> 401 generic.
//
// SECURITY:
//   - Disabled outside local mode (404), guarded first, before any body parse or auth.
//   - Wrong current password (or no LocalCredential row) -> generic 401 unauthorized (no leak of
//     which field failed, mirroring local-login).
//   - currentPassword bounded (max 1024) so an unbounded body cannot push ~1MB through argon2 per
//     request (cso A07 DoS amplifier). newPassword min 8, max 1024 (same bound).
//   - Per-USER throttle (keyed by the authed userId): N failed current-password verifies within
//     WINDOW_MS trip 429, so a stolen session cannot brute-force the current password to change it.
//     Best-effort, per-process (a durable lockout is the same documented S2/GA follow-up local-login
//     carries). The change does NOT revoke the existing session (the signing key is unchanged); a
//     session-revoke-on-change is a documented GA follow-up.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { resolveAuthMode } from "../../auth/auth-mode.js";
import { resolveAuth } from "../../middleware/auth.js";
import { webOrigins } from "../oauth/request-origin.js";
import { hashPassword, verifyPassword } from "../../auth/local-provider.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const PasswordBodySchema = z.object({
  // The current password, bounded like local-login (an unbounded value would push ~1MB through
  // argon2 per request). min 1: any non-empty string (a wrong one fails the verify, generic 401).
  currentPassword: z.string().min(1).max(1024),
  // The new password. min 8 mirrors the bootstrap SetupBodySchema's password floor; max 1024 is the
  // same argon2 DoS bound.
  newPassword: z.string().min(8).max(1024),
});

// Per-user in-memory throttle against current-password brute force. A sliding window of recent
// FAILED current-password verifies per userId; once it reaches MAX_FAILURES within WINDOW_MS the
// user is throttled (429) until the window slides. Best-effort and per-process (a durable lockout is
// the documented S2/GA follow-up, same as local-login). Bounded map + eviction so a flood of
// distinct subjects cannot grow it without limit.
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_THROTTLE_KEYS = 50_000;
const failures = new Map<string, number[]>();

function recentFailures(userId: string, now: number): number[] {
  const arr = (failures.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  failures.set(userId, arr);
  return arr;
}

function evictThrottleEntriesIfNeeded(now: number): void {
  if (failures.size < MAX_THROTTLE_KEYS) return;
  for (const [key, ts] of failures) {
    if (ts.every((t) => now - t >= WINDOW_MS)) failures.delete(key);
  }
  while (failures.size >= MAX_THROTTLE_KEYS) {
    const oldest = failures.keys().next().value;
    if (oldest === undefined) break;
    failures.delete(oldest);
  }
}

function recordFailure(userId: string, now: number): void {
  if (!failures.has(userId)) evictThrottleEntriesIfNeeded(now);
  recentFailures(userId, now).push(now);
}

// Test-only: clear the throttle so a test starts from a clean window. Never called in production.
export function __resetLocalPasswordThrottleForTest(): void {
  failures.clear();
  nowFn = Date.now;
}

// The clock seam (production uses Date.now; a test can drive it). Reset by the throttle reset above.
let nowFn: () => number = Date.now;

// Test-only: install a deterministic clock for the throttle window. Never called in production.
export function __setLocalPasswordNowForTest(fn: () => number): void {
  nowFn = fn;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// The SAME local-mode same-origin cookie-mutation gate the onRequest auth hook applies (the console
// is cookie-only, so a mutating POST authenticates via the cookie ONLY when its Origin is in the
// web-origin allowlist). Mirrors middleware/auth.ts localCookieMutationAllowed.
function cookieMutationAllowed(requestOrigin: string | undefined): boolean {
  if (resolveAuthMode() !== "local") return false;
  if (!requestOrigin) return false;
  return webOrigins().includes(requestOrigin);
}

export function registerLocalPasswordRoute(app: FastifyInstance, prisma: PrismaClient): void {
  app.route({
    method: "POST",
    url: "/auth/local/password",
    // authRequired:false so the MODE guard returns 404 in firebase/oidc BEFORE auth (no leak); the
    // handler resolves the session itself.
    config: { authRequired: false },
    handler: async (request, reply) => {
      // Disabled outside local mode: a cloud (firebase/oidc) instance has no password endpoint.
      if (resolveAuthMode() !== "local") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }

      // Resolve the authed session (cookie-only console -> require an allowlisted Origin on this
      // mutating POST, the same CSRF gate the onRequest hook applies). No valid session -> 401.
      const allowed = cookieMutationAllowed(firstHeader(request.headers.origin));
      const authResult = await resolveAuth(
        prisma,
        request.headers.authorization,
        request.cookies?.["__session"],
        true,
        allowed,
      );
      if (!authResult.ok) {
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized },
        });
      }
      const { userId } = authResult.auth;

      const parsed = PasswordBodySchema.safeParse(request.body ?? {});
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

      const { currentPassword, newPassword } = parsed.data;
      const now = nowFn();

      // Throttle BEFORE argon2 work, so a flooded user cannot also burn CPU.
      if (recentFailures(userId, now).length >= MAX_FAILURES) {
        return reply.code(STATUS.tooManyRequests).send({
          ok: false,
          error: { code: ERROR_CODE.rateLimited, message: ERROR_MESSAGE.rateLimited },
        });
      }

      const cred = await prisma.localCredential.findUnique({
        where: { userId },
        select: { passwordHash: true },
      });

      // No credential row (e.g. an OIDC/Firebase-provisioned user reaching here) or a wrong current
      // password both yield the generic 401, no factor leak. verifyPassword swallows a malformed
      // hash to false.
      const ok = cred ? await verifyPassword(cred.passwordHash, currentPassword) : false;
      if (!ok) {
        recordFailure(userId, now);
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized },
        });
      }

      const passwordHash = await hashPassword(newPassword);
      await prisma.localCredential.update({
        where: { userId },
        data: { passwordHash },
      });

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
