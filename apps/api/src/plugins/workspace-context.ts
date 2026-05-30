import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";

export interface WorkspaceContext {
  workspaceId: "ws_founder_home";
  ownerUserId: "owner_founder";
}

declare module "fastify" {
  interface FastifyRequest {
    workspaceContext: WorkspaceContext;
  }
}

const plugin: FastifyPluginAsync = async (app) => {
  app.decorateRequest("workspaceContext", null);
  app.addHook("preHandler", async (request) => {
    request.workspaceContext = {
      workspaceId: "ws_founder_home",
      ownerUserId: "owner_founder"
    };
  });
};

export const workspaceContextPlugin = fp(plugin, {
  name: "workspace-context"
});
