// CON-34 PR2: the self-host License control-plane endpoints the console License
// page consumes (design §5.3 / §7).
//
//   GET  /selfhost/license          (authRequired:true): the current evaluated
//     license state (tier, status, expiry, limits, the GRACE/DEGRADED banner).
//     Reads the active row, advances the monotonic clock high-water-mark, and
//     returns the view. On a fresh box (no license) it returns the UNLICENSED view
//     with the import CTA banner.
//
//   POST /selfhost/license/import   (authRequired:true): verify a pasted/uploaded
//     signed token against the bundled trust bundle, persist it (replacing any
//     prior row, carrying the clock high-water-mark forward), and return the
//     re-evaluated state. An unverifiable token is a 400 with the verify reason;
//     nothing is persisted.
//
// Both are authRequired:true: only an authenticated operator (the console, after
// the bootstrap auto-login) reads or imports a license, exactly like the
// /setup/inference and /access-tokens surfaces. These are CONTROL-PLANE endpoints,
// not the write-gate enforcement: blocking new connections / ingest when DEGRADED
// is CON-34 PR3 (CON-50). Reads are never gated here or there.
//
// No em dashes (CLAUDE.md).

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PrismaClient } from "@connectai/database";
import { ERROR_CODE, STATUS } from "../constants.js";
import { getLicenseState, importLicense } from "../application/services/license/license-service.js";

const ImportBodySchema = z.object({
  // The signed PASETO v4.public token, pasted or read from an uploaded file by the
  // console. Bounded so a pathological paste cannot wedge the verifier.
  token: z.string().min(1).max(8192),
});

// A human-facing message per verify failure (the console renders error.message).
// The raw reason rides in error.details for precise client handling / display.
const VERIFY_MESSAGE: Record<string, string> = {
  missing_token: "No license token was provided.",
  untrusted_kid: "This license was signed by a key this instance does not trust.",
  bad_signature: "This license token failed signature verification.",
  malformed: "This license token is malformed.",
  bad_claims: "This license token's claims are not well-formed.",
};

export function registerLicenseRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  app.route({
    method: "GET",
    url: "/selfhost/license",
    config: { authRequired: true },
    handler: async (_request, reply) => {
      const view = await getLicenseState(prisma);
      return reply.code(STATUS.ok).send({ ok: true, data: view });
    },
  });

  app.route({
    method: "POST",
    url: "/selfhost/license/import",
    config: { authRequired: true },
    handler: async (request, reply) => {
      const parsed = ImportBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: "A license token string is required.",
          },
        });
      }

      const result = await importLicense(prisma, parsed.data.token);
      if (!result.ok) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: VERIFY_MESSAGE[result.reason] ?? "This license token could not be verified.",
            details: { reason: result.reason },
          },
        });
      }

      return reply.code(STATUS.ok).send({ ok: true, data: result.view });
    },
  });
}
