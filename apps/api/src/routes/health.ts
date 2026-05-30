import type { FastifyPluginAsync } from "fastify";
import { ok } from "../envelope";

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get("/health", async () =>
    ok({
      service: "cobrain-api",
      status: "ok"
    })
  );
};

