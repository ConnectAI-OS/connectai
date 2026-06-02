// Query route (stage/queryable-demo). POST /query -> operationId answerQuestion.
// authRequired:true (the auth hook resolves the session-bound { userId,
// workspaceId } before the handler runs and wraps the request in the tenant ALS
// context). The route schema declares NO workspaceId field (SR-1); the body
// carries only { question }.

import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { PostQuerySchema } from "../openapi/registry.js";
import { createQueryController } from "../controllers/query.controller.js";

export function createQueryRoutes(): ControllerDefinition {
  const handlers = createQueryController();
  return {
    basePath: "/query",
    routes: [
      defineRoute({
        method: "POST",
        path: "",
        summary: "Answer a natural-language question grounded in the company brain",
        tags: ["query"],
        schema: PostQuerySchema,
        handler: handlers.answerQuestion,
        options: { authRequired: true },
      }),
    ],
  };
}
