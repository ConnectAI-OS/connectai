import Fastify from "fastify";
import { ZodError } from "zod";
import { fail } from "./envelope";
import { workspaceContextPlugin } from "./plugins/workspace-context";
import { healthRoutes } from "./routes/health";
import { v1Routes } from "./routes/v1";

export function buildApp() {
  const app = Fastify({
    logger: false
  });

  app.register(workspaceContextPlugin);
  app.register(healthRoutes);
  app.register(v1Routes);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.status(400).send(
        fail(
          "validation_failed",
          "Response or request validation failed.",
          error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message
          }))
        )
      );
      return;
    }

    reply.status(500).send(fail("internal_error", "Unexpected API scaffold error."));
  });

  return app;
}

