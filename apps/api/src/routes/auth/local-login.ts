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
// Imported as a namespace so a test can spy on verifyPassword (pinning the unknown-email
// dummy-verify timing-oracle defense, test-8) through the live binding.
import * as localProvider from "../../auth/local-provider.js";
import { issueSession, SESSION_TTL_SECONDS } from "../../auth/local-provider.js";
import { cookieSecure } from "../../auth/cookie-secure.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const LoginBodySchema = z.object({
  // Bound both fields: an unbounded password would let an attacker push ~1MB (the Fastify
  // body cap) through argon2 per request, a cheap CPU/memory DoS amplifier (cso A07). 1024
  // is far above any real passphrase. Email is bounded for the same hygiene.
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(1024),
});

// A fixed, well-formed argon2id hash for the unknown-email dummy verify (a real hash of a random
// throwaway value). verifyPassword on this always returns false; its only purpose is to spend the
// same argon2 time the wrong-password path does, so unknown-email and wrong-password are
// indistinguishable by latency. Not a credential: it gates nothing.
const DUMMY_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$+D4eodz2li10rx09sfsBDw$6chnVZSvqMAv8waGTHKBZ6ZGQVulzVDjlMsbW7dszo8";

// Per-email in-memory throttle. A sliding window of recent FAILURE timestamps per email; once it
// reaches MAX_FAILURES within WINDOW_MS the email is throttled (429) until the window slides.
//
// This is best-effort and per-process: it has NO IP dimension (a botnet of distinct emails is not
// slowed) and NO durable lockout across replicas/restarts. The IP-dimension throttle and a durable
// LocalCredential.lockedUntil are a documented S2/GA follow-up.
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
// Bound the map so a flood of DISTINCT emails (each seeding one entry) cannot grow it without limit
// (a slow memory-DoS). On insert past the cap, sweep empty entries first, then evict the oldest by
// insertion order (Map preserves it) until back under the cap. 50k entries is far above any honest
// single-instance working set yet caps the worst case at a few MB.
const MAX_THROTTLE_KEYS = 50_000;
const failures = new Map<string, number[]>();

function recentFailures(email: string, now: number): number[] {
  const arr = (failures.get(email) ?? []).filter((t) => now - t < WINDOW_MS);
  failures.set(email, arr);
  return arr;
}

// Keep the throttle map bounded: drop entries whose window has fully slid (empty after filtering),
// then, if still over the cap, evict oldest-inserted entries. Called before inserting a new key.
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

function recordFailure(email: string, now: number): void {
  if (!failures.has(email)) evictThrottleEntriesIfNeeded(now);
  // recentFailures already prunes the window AND writes the entry back; push the new failure onto
  // that same array (single source of truth, no second Map.set).
  recentFailures(email, now).push(now);
}

// Test-only: clear the throttle so a test starts from a clean window. Never called in production.
export function __resetLocalLoginThrottleForTest(): void {
  failures.clear();
  nowFn = Date.now;
}

// The clock seam. Production uses Date.now; a test can drive it (proving the throttle WINDOW SLIDES
// rather than locking out permanently, test-4) without fake timers fighting argon2. Reset by the
// throttle reset above.
let nowFn: () => number = Date.now;

// Test-only: install a deterministic clock for the throttle window. Never called in production.
export function __setLocalLoginNowForTest(fn: () => number): void {
  nowFn = fn;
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

      const { password } = parsed.data;
      // Normalize the login email (trim + lowercase) and use the SAME normalized value for BOTH the
      // throttle key and the credential lookup. Without this, "Foo@x.com" and " foo@x.com" address
      // the same account but split the throttle counter (a bypass) and miss the (normalized) stored
      // handle. createLocalAdmin normalizes identically so the stored email matches.
      const email = parsed.data.email.trim().toLowerCase();
      const now = nowFn();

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
        ok = await localProvider.verifyPassword(cred.passwordHash, password);
      } else {
        // Spend the same argon2 time on the unknown-email path; the result is discarded.
        await localProvider.verifyPassword(DUMMY_HASH, password);
      }

      if (!cred || !ok) {
        recordFailure(email, now);
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: { code: ERROR_CODE.unauthorized, message: ERROR_MESSAGE.unauthorized },
        });
      }

      const token = await issueSession(cred.user.authSubjectId);
      reply.setCookie("__session", token, {
        httpOnly: true,
        // Secure derived from the deployment scheme (cookieSecure), not the emulator flag alone, so
        // a plain-http self-host instance does not silently drop the session (cor-3).
        secure: cookieSecure(),
        sameSite: "lax",
        maxAge: SESSION_TTL_SECONDS,
        path: "/",
      });

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
