// POST /auth/session. Lifted-adapted from crew-workforce Stafr
// agent-configuration-service/src/app/api/auth/session/route.ts. The Next.js coupling
// (NextResponse, response.cookies) is severed: cookies are set via @fastify/cookie's
// reply.setCookie. authRequired:false (this is how a client establishes a session).
//
// Body { idToken }. Emulator: verifyIdToken then store the id token directly (the emulator
// does not support createSessionCookie; id tokens expire in ~1h, acceptable for local dev).
// Production: createSessionCookie(idToken, { expiresIn }). The __session cookie is httpOnly,
// sameSite lax, secure outside the emulator. Invalid token -> 401 envelope (no leak).
//
// These routes need raw reply access for cookies, so they are registered directly on the
// Fastify instance (not through the typed defineRoute adapter, which does not expose reply).
// config.authRequired:false keeps the onRequest auth hook from gating them.

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getFirebaseAuth } from "../../lib/firebase-admin.js";
import { resolveAuthMode } from "../../auth/auth-mode.js";
import { cookieSecure } from "../../auth/cookie-secure.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const SESSION_DURATION_MS = 60 * 60 * 24 * 5 * 1000; // 5 days
const SessionBodySchema = z.object({ idToken: z.string().min(1) });

export function registerSessionRoute(app: FastifyInstance): void {
  app.route({
    method: "POST",
    url: "/auth/session",
    config: { authRequired: false },
    handler: async (request, reply) => {
      // Firebase-only: in a self-host (local/oidc) instance a client establishes its session via
      // POST /auth/local/login (or the OIDC flow), so the Firebase id-token exchange is disabled
      // (404). The firebase code path below is left byte-identical. Guarded first, before any body
      // parse, so the disabled route reveals nothing about the request.
      if (resolveAuthMode() !== "firebase") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }

      const parsed = SessionBodySchema.safeParse(request.body ?? {});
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

      const { idToken } = parsed.data;
      const authEmulatorHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];

      let cookieValue: string;
      try {
        if (authEmulatorHost) {
          await getFirebaseAuth().verifyIdToken(idToken);
          cookieValue = idToken;
        } else {
          cookieValue = await getFirebaseAuth().createSessionCookie(idToken, {
            expiresIn: SESSION_DURATION_MS,
          });
        }
      } catch {
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: {
            code: ERROR_CODE.unauthorized,
            message: ERROR_MESSAGE.unauthorized,
          },
        });
      }

      reply.setCookie("__session", cookieValue, {
        httpOnly: true,
        // Shared with local-login.ts so the set and the read agree (cookieSecure derives Secure from
        // the deployment scheme, falling back to the emulator-aware default for the dev path).
        secure: cookieSecure(),
        sameSite: "lax",
        maxAge: SESSION_DURATION_MS / 1000,
        path: "/",
      });

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
