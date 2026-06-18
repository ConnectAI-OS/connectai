import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../constants.js";
import {
  createConnectorRequest,
  validateConnectorRequestSecrets,
  type CreateConnectorRequestInput,
} from "../application/services/connector-requests/create-connector-request.js";

const ConnectorRequestBodySchema = z.object({
  toolName: z.string().trim().min(2).max(120),
  officialUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:";
      } catch {
        return false;
      }
    }, "Enter the official website for this tool."),
  workEmail: z.string().trim().email().max(320),
  primaryJobToBeDone: z.string().trim().min(20).max(800),
  requestedAccessMode: z.enum(["read_only", "read_write"]),
  source: z.enum(["marketing", "saas_connections", "selfhost_connections"]),
  deploymentMode: z.enum(["saas", "selfhost"]).optional(),
  exampleTaskOrQuestion: z.string().trim().max(800).optional(),
  documentationUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:";
      } catch {
        return false;
      }
    }, "Enter a valid HTTPS documentation URL.")
    .optional(),
  urgency: z.string().trim().max(240).optional(),
  existingWorkaround: z.string().trim().max(800).optional(),
  selfHostReplyContext: z.string().trim().max(800).optional(),
});

function validationError(details: Array<{ path: string; message: string }>) {
  return {
    ok: false as const,
    error: {
      code: ERROR_CODE.validationFailed,
      message: ERROR_MESSAGE.validationFailed,
      details,
    },
  };
}

export function registerConnectorRequestRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
): void {
  app.route({
    method: "POST",
    url: "/connector-requests",
    config: { authRequired: false },
    handler: async (request, reply) => {
      const parsed = ConnectorRequestBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(STATUS.badRequest).send(
          validationError(
            parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          ),
        );
      }

      const payload: CreateConnectorRequestInput = parsed.data;
      const secretIssues = validateConnectorRequestSecrets(payload);
      if (secretIssues.length > 0) {
        return reply.code(STATUS.badRequest).send(validationError(secretIssues));
      }

      try {
        const result = await createConnectorRequest(prisma, payload);
        return reply.code(STATUS.ok).send({
          ok: true,
          data: {
            requestId: result.requestId,
            status: "accepted",
            dedupeState: result.dedupeState,
          },
        });
      } catch {
        return reply.code(STATUS.internal).send({
          ok: false,
          error: {
            code: ERROR_CODE.internal,
            message: ERROR_MESSAGE.internal,
          },
        });
      }
    },
  });
}
