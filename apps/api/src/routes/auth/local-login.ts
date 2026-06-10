// POST /auth/local/login. The self-host (AUTH_MODE=local) password login: exchange an
// email+password for a signed __session cookie (the jose HS256 token the local IdentityProvider
// verifies). Pattern-matched to session.ts (raw Fastify route on the instance, authRequired:false,
// zod body, ERROR_CODE/ERROR_MESSAGE/STATUS, the SAME cookie attributes).
//
// Disabled outside local mode: in AUTH_MODE=firebase (or oidc) the route returns 404 not_found, so
// a cloud instance never exposes a password endpoint. The session cookie is set EXACTLY like
// session.ts: httpOnly, sameSite lax, secure unless the Firebase emulator is set, maxAge =
// SESSION_TTL_SECONDS, path '/'.
//
// SECURITY:
//   - Generic 401 on BOTH wrong-password and unknown-email (no factor leak).
//   - Timing-oracle defense: on an unknown email we still run a dummy argon2 verify against a
//     fixed hash so the unknown-email path costs the same as the wrong-password path (an attacker
//     cannot distinguish a registered email by response latency).
//   - Throttle: a per-email in-memory sliding-window counter trips to 429 rate_limited after
//     MAX_FAILURES failures within WINDOW_MS. This is best-effort and per-process (a multi-replica
//     deploy each keep their own counter). A DURABLE account lockout is a documented follow-up
//     (S2/GA): persist the failure count + a lockedUntil on LocalCredential and check it here.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { resolveAuthMode } from "../../auth/auth-mode.js";
import { verifyPassword, issueSession, SESSION_TTL_SECONDS } from "../../auth/local-provider.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const LoginBodySchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
});

// A fixed, well-formed argon2id hash for the unknown-email dummy verify (a real hash of a random
// throwaway value). verifyPassword on this always returns false; its only purpose is to spend the
// same argon2 time the wrong-password path does, so unknown-email and wrong-password are
// indistinguishable by latency. Not a credential: it gates nothing.
const DUMMY_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$+D4eodz2li10rx09sfsBDw$6chnVZSvqMAv8waGTHKBZ6ZGQVulzVDjlMsbW7dszo8";

// Per-email in-memory throttle. A sliding window of recent FAILURE timestamps per email; once it
// reaches MAX_FAILURES within WINDOW_MS the email is throttled (429) until the window slides.
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const failures = new Map<string, number[]>();

function recentFailures(email: string, now: number): number[] {
  const arr = (failures.get(email) ?? []).filter((t) => now - t < WINDOW_MS);
  failures.set(email, arr);
  return arr;
}

function recordFailure(email: string, now: number): void {
  const arr = recentFailures(email, now);
  arr.push(now);
  failures.set(email, arr);
}

// Test-only: clear the throttle so a test starts from a clean window. Never called in production.
export function __resetLocalLoginThrottleForTest(): void {
  failures.clear();
}

export function registerLocalLoginRoute(app: FastifyInstance, prisma: PrismaClient): void {
  app.route({
    method: "POST",
    url: "/auth/local/login",
    config: { authRequired: false },
    handler: async (request, reply) => {
      // Disabled outside local mode: a cloud (firebase/oidc) instance has no password endpoint.
      if (resolveAuthMode() !== "local") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }

      const parsed = LoginBodySchema.safeParse(request.body ?? {});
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

      const { email, password } = parsed.data;
      const now = Date.now();

      // Throttle BEFORE doing argon2 work, so a flooded email cannot also burn CPU.
      if (recentFailures(email, now).length >= MAX_FAILURES) {
        return reply.code(STATUS.tooManyRequests).send({
          ok: false,
          error: { code: ERROR_CODE.rateLimited, message: ERROR_MESSAGE.rateLimited },
        });
      }

      // Look up the credential by login email. The User lookup runs with NO ambient workspace
      // context (the @connectai/database $extends exempts the pre-auth lookup), same as signup.
      const cred = await prisma.localCredential.findUnique({
        where: { email },
        select: { passwordHash: true, user: { select: { authSubjectId: true } } },
      });

      // Timing-oracle defense: verify against the real hash when the email exists, else a dummy
      // hash, so both paths cost one argon2 verify. Either way a mismatch is the generic 401.
      let ok = false;
      if (cred) {
        ok = await verifyPassword(cred.passwordHash, password);
      } else {
        // Spend the same argon2 time on the unknown-email path; the result is discarded.
        await verifyPassword(DUMMY_HASH, password);
      }

      if (!cred || !ok) {
        recordFailure(email, now);
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized },
        });
      }

      const token = await issueSession(cred.user.authSubjectId);
      const authEmulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
      reply.setCookie("__session", token, {
        httpOnly: true,
        secure: !authEmulatorHost,
        sameSite: "lax",
        maxAge: SESSION_TTL_SECONDS,
        path: "/",
      });

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
