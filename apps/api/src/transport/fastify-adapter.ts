// Fastify adapter (NEW in cobrain): re-homes the validation + response-mapping logic
// from FairShareEstate functions/src/transport/rest/router.ts (lines 156-217) onto
// Fastify routes. Single source of typing truth = the defineRoute zod schemas, so we
// deliberately do NOT use fastify-type-provider-zod.
//
// For each RouteEntry we register fastify.route({ method, url: basePath + path, handler }).
// In the handler wrapper we:
//   1. parse params / query / body with the route's zod schemas,
//   2. build the typed ApiRequest (params/query/body/userId/userEmail/requestId/raw),
//   3. call entry.handler,
//   4. map the returned ApiResponse to the Fastify reply:
//        ok:true  -> 201 for POST else 200, body { ok:true, data }
//        ok:false -> error.statusHint ?? 500, body { ok:false, error:{ code,message,details } }
//                    (statusHint is consumed here, never serialized)
//   5. catch ZodError -> 400 { ok:false, error:{ code:"validation_failed", message, details:[{path,message}] } }.

import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RouteHandlerMethod,
} from "fastify";
import type {
  ApiRequest,
  ApiResponse,
  ControllerDefinition,
  RouteEntry,
} from "./types.js";
import { ERROR_CODE, ERROR_MESSAGE, HTTP_METHOD, STATUS } from "../constants.js";

// Fastify uses `:param` URL params just like the RouteEntry path convention,
// so basePath + path is registered directly (no `{param}` rewriting needed).
function buildHandler(entry: RouteEntry): RouteHandlerMethod {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      // Parse + validate params.
      const params = entry.schema.params
        ? entry.schema.params.parse(request.params ?? {})
        : {};

      // Parse + validate querystring.
      const query = entry.schema.querystring
        ? entry.schema.querystring.parse(request.query ?? {})
        : {};

      // Parse + validate body (for POST/PUT).
      let body: unknown;
      if (entry.schema.body) {
        body = entry.schema.body.parse(request.body ?? {});
      }

      // Build the typed request and call the handler. userId/userEmail are
      // empty until an auth middleware is added (out of scope for the scaffold).
      const typedReq: ApiRequest = {
        params: params as never,
        query: query as never,
        body: body as never,
        userId: "",
        userEmail: undefined,
        requestId: randomUUID(),
        raw: request.raw,
      };

      const result: ApiResponse<unknown> = await entry.handler(typedReq as never);

      if (!result.ok) {
        const status = result.error.statusHint ?? STATUS.internal;
        return reply.code(status).send({
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            details: result.error.details,
          },
        });
      }

      const successStatus =
        entry.method === HTTP_METHOD.POST ? STATUS.created : STATUS.ok;
      return reply.code(successStatus).send({ ok: true, data: result.data });
    } catch (error) {
      if (error instanceof ZodError) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: ERROR_MESSAGE.validationFailed,
            details: error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
        });
      }
      request.log.error(error);
      return reply.code(STATUS.internal).send({
        ok: false,
        error: { code: ERROR_CODE.internal, message: ERROR_MESSAGE.internal },
      });
    }
  };
}

export function registerControllers(
  fastify: FastifyInstance,
  definitions: ControllerDefinition[],
): void {
  for (const def of definitions) {
    for (const entry of def.routes) {
      const url = `${def.basePath}${entry.path}`.replace(/\/+$/, "") || "/";

      // RouteOptions.authRequired / streaming / rateLimit are RESERVED in this scaffold:
      // there is no auth, streaming, or rate-limit layer yet, so the adapter cannot enforce
      // them. Rather than silently ignore a route that asks for protection (a false sense of
      // security), fail LOUDLY at registration time. These become no-ops only once the
      // corresponding layer lands in a later stage.
      if (entry.options?.authRequired === true) {
        throw new Error(
          `RouteOptions.authRequired is not yet enforced; implemented in a later stage (route ${entry.method} ${url}).`,
        );
      }
      if (entry.options?.streaming === true) {
        throw new Error(
          `RouteOptions.streaming is not yet enforced; implemented in a later stage (route ${entry.method} ${url}).`,
        );
      }
      if (entry.options?.rateLimit !== undefined) {
        throw new Error(
          `RouteOptions.rateLimit is not yet enforced; implemented in a later stage (route ${entry.method} ${url}).`,
        );
      }

      fastify.route({
        method: entry.method,
        url,
        handler: buildHandler(entry),
      });
    }
  }
}
