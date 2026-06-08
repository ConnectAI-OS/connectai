// POST /auth/signout. Lifted-adapted from crew-workforce predecessor
// agent-configuration-service/src/app/api/auth/signout/route.ts. The Next.js NextResponse /
// redirect GET path is dropped; only the cookie-clear POST is ported. authRequired:false.
// Clears __session (maxAge 0). Registered directly on Fastify for raw reply cookie access.

import type { FastifyInstance } from "fastify";
import { STATUS } from "../../constants.js";

export function registerSignoutRoute(app: FastifyInstance): void {
  app.route({
    method: "POST",
    url: "/auth/signout",
    config: { authRequired: false },
    handler: async (_request, reply) => {
      reply.setCookie("__session", "", {
        httpOnly: true,
        maxAge: 0,
        path: "/",
      });
      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
