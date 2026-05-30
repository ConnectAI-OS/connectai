import { describe, expect, it } from "vitest";
import { buildApp } from "../app";

describe("Fastify API scaffold", () => {
  it("returns health in the shared envelope", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      data: {
        service: "cobrain-api",
        status: "ok"
      }
    });
  });

  it("derives workspace scope server-side for fixture routes", async () => {
    const app = buildApp();
    const response = await app.inject({ method: "GET", url: "/v1/workspace" });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data.id).toBe("ws_founder_home");
  });

  it("does not expose mutating scaffold routes", async () => {
    const app = buildApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/actions/act_calendar_followup/approve",
      payload: { workspaceId: "ws_attacker" }
    });

    expect(response.statusCode).toBe(404);
  });
});

