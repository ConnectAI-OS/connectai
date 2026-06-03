// Unit: 5xx responses never leak internal error detail (sec-0). Two layers are proven:
//   1. get-workspace's catch path returns a generic internal envelope with NO details, even when
//      the repo throws a tenancy-backstop message that embeds a live workspaceId.
//   2. the fastify-adapter strips `error.details` on ANY 5xx (defense-in-depth) while keeping 4xx
//      details (validation paths), so no service can reintroduce the leak.

import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { getWorkspace } from "../../src/application/services/workspaces/get-workspace.js";
import { registerControllers } from "../../src/transport/fastify-adapter.js";
import { defineRoute } from "../../src/transport/types.js";
import { z } from "zod";
import type {
  WorkspaceRepository,
} from "../../src/application/ports/workspace-repository.js";
import type { AppContext } from "../../src/application/context.js";

const SECRET_DETAIL =
  "Tenancy violation: User.findMany ran inside workspaceId=wsp-LIVE-SECRET";

describe("5xx no-leak (sec-0)", () => {
  it("getWorkspace internal path returns a generic envelope with NO details", async () => {
    const repo: WorkspaceRepository = {
      getById: async () => {
        throw new Error(SECRET_DETAIL);
      },
      create: async () => {
        throw new Error("unused");
      },
    };
    const ctx: AppContext = {
      requestId: "req-1",
      actor: { userId: "u", workspaceId: "wsp-A" },
      now: new Date(),
      // silent logger so the boundary log does not spam test output
      logger: { error: () => {} },
    };

    const result = await getWorkspace(ctx, { id: "wsp-A" }, { workspaceRepository: repo });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.statusHint).toBe(500);
    expect(result.error.details).toBeUndefined();
    expect(JSON.stringify(result.error)).not.toContain("SECRET");
  });

  it("the adapter strips details on a 5xx but keeps them on a 4xx", async () => {
    const app = Fastify();
    registerControllers(app, [
      {
        basePath: "/leak",
        routes: [
          defineRoute({
            method: "GET",
            path: "/500",
            summary: "force a 500 with details",
            tags: ["test"],
            schema: { params: z.object({}), response: z.object({}) },
            handler: async () => ({
              ok: false,
              error: {
                code: "internal_error",
                message: "Unexpected error in api handler.",
                statusHint: 500,
                details: { message: SECRET_DETAIL },
              },
            }),
            options: { authRequired: false },
          }),
          defineRoute({
            method: "GET",
            path: "/400",
            summary: "force a 400 with details",
            tags: ["test"],
            schema: { params: z.object({}), response: z.object({}) },
            handler: async () => ({
              ok: false,
              error: {
                code: "validation_failed",
                message: "Invalid request.",
                statusHint: 400,
                details: [{ path: "name", message: "Required" }],
              },
            }),
            options: { authRequired: false },
          }),
        ],
      },
    ]);
    await app.ready();

    const res500 = await app.inject({ method: "GET", url: "/leak/500" });
    expect(res500.statusCode).toBe(500);
    const body500 = res500.json();
    expect(body500.error.details).toBeUndefined();
    expect(res500.body).not.toContain("SECRET");

    const res400 = await app.inject({ method: "GET", url: "/leak/400" });
    expect(res400.statusCode).toBe(400);
    const body400 = res400.json();
    expect(body400.error.details).toEqual([{ path: "name", message: "Required" }]);

    await app.close();
  });
});
