// POST /tool-requests. Public (authRequired:false) marketing lead-capture for the
// "request the tools you use" form on the marketing page. Validates { tool, url?, email }
// with Zod and persists a ToolRequest row. Returns the standard { ok, data } envelope and
// never echoes back stored PII. No rate-limiting yet (no rate-limit layer exists in the
// adapter); flagged as a follow-up. No em dashes (CLAUDE.md).
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const ToolRequestBodySchema = z.object({
  tool: z.string().trim().min(1).max(200),
  url: z.string().trim().max(2048).optional(),
  email: z.string().trim().email().max(320),
});

export function registerToolRequestRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
): void {
  app.route({
    method: "POST",
    url: "/tool-requests",
    config: { authRequired: false },
    handler: async (request, reply) => {
      const parsed = ToolRequestBodySchema.safeParse(request.body ?? {});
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

      const { tool, url, email } = parsed.data;
      try {
        await prisma.toolRequest.create({ data: { tool, url: url ?? null, email } });
      } catch {
        // Never leak DB internals on a public endpoint; return the standard envelope.
        return reply.code(STATUS.internal).send({
          ok: false,
          error: {
            code: ERROR_CODE.internal,
            message: ERROR_MESSAGE.internal,
          },
        });
      }

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
