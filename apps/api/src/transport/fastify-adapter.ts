// Fastify adapter (NEW in connectai): re-homes the validation + response-mapping logic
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

      // Build the typed request and call the handler. userId/workspaceId are set by the
      // onRequest auth hook (request.auth); they are "" on authRequired:false routes where no
      // auth runs. workspaceId is session-bound here and never read from request input (SR-1).
      const typedReq: ApiRequest = {
        params: params as never,
        query: query as never,
        body: body as never,
        userId: request.auth?.userId ?? "",
        workspaceId: request.auth?.workspaceId ?? "",
        userEmail: undefined,
        requestId: randomUUID(),
        raw: request.raw,
        logger: request.log,
      };

      const result: ApiResponse<unknown> = await entry.handler(typedReq as never);

      if (!result.ok) {
        const status = result.error.statusHint ?? STATUS.internal;
        // sec-0 defense-in-depth: strip `details` on ANY 5xx so no service can reintroduce a
        // leak of internal error text (tenancy-backstop messages embed live workspaceIds; Prisma
        // internals embed schema detail). 4xx details (e.g. zod validation paths) are safe and
        // kept, since they describe the caller's own input.
        const details = status >= STATUS.internal ? undefined : result.error.details;
        return reply.code(status).send({
          ok: false,
          error: {
            code: result.error.code,
            message: result.error.message,
            details,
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

      // authRequired is ENFORCED (F1): stash it on the Fastify route `config` so the onRequest
      // auth hook can read it (request.routeOptions.config.authRequired) and enforce it. Default
      // true: a route is protected unless it opts out with authRequired:false.
      //
      // streaming / rateLimit remain RESERVED: there is no streaming or rate-limit layer yet, so
      // the adapter cannot honor them. Rather than silently ignore a route that asks for that
      // protection (a false sense of security), fail LOUDLY at registration time.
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

      const authRequired = entry.options?.authRequired ?? true;

      fastify.route({
        method: entry.method,
        url,
        config: { authRequired },
        handler: buildHandler(entry),
      });
    }
  }
}
