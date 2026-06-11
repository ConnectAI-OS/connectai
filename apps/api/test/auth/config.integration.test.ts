// Integration: GET /config is the unauthenticated runtime-config endpoint the SPA reads at load
// to learn how this instance authenticates (so auth mode is runtime, not a build-time VITE_*).
// Registered on a bare Fastify instance (no DB, no auth hook needed; the route is authRequired:false
// and reads only env). Proves the body shape + each field's env derivation, and that NO secret
// leaks into the body. No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerConfigRoute } from "../../src/routes/config.js";

const KEYS = ["AUTH_MODE", "PUBLIC_BASE_URL", "WEB_ORIGIN", "COBRAIN_INFERENCE_PROVIDER"] as const;
const prev: Record<string, string | undefined> = Object.fromEntries(
  KEYS.map((k) => [k, process.env[k]]),
);

let app: FastifyInstance;

beforeEach(async () => {
  for (const k of KEYS) delete process.env[k];
  app = Fastify();
  registerConfigRoute(app);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

afterAll(() => {
  for (const k of KEYS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

function getConfig() {
  return app.inject({ method: "GET", url: "/config" });
}

describe("GET /config", () => {
  it("is unauthenticated and returns the default firebase/hosted shape", async () => {
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    const res = await getConfig();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      data: {
        authMode: "firebase",
        publicBaseUrl: "https://app.example.com",
        inferenceMode: "hosted",
      },
    });
  });

  it("reports authMode=local when AUTH_MODE=local (runtime, no rebuild)", async () => {
    process.env["AUTH_MODE"] = "local";
    process.env["WEB_ORIGIN"] = "http://localhost:5173";
    expect((await getConfig()).json().data.authMode).toBe("local");
  });

  it("prefers PUBLIC_BASE_URL over WEB_ORIGIN for publicBaseUrl", async () => {
    process.env["PUBLIC_BASE_URL"] = "https://public.example.com";
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    expect((await getConfig()).json().data.publicBaseUrl).toBe("https://public.example.com");
  });

  it("falls back to WEB_ORIGIN when PUBLIC_BASE_URL is unset", async () => {
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    expect((await getConfig()).json().data.publicBaseUrl).toBe("https://app.example.com");
  });

  it("reports inferenceMode=local when the provider is ollama, byo when byo, else hosted", async () => {
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    expect((await getConfig()).json().data.inferenceMode).toBe("local");

    // S3 / TASK-23: a bring-your-own hosted provider reports a distinct mode so
    // the console can show "BYO (operator endpoint)" vs ConnectAI-hosted.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    expect((await getConfig()).json().data.inferenceMode).toBe("byo");

    process.env["COBRAIN_INFERENCE_PROVIDER"] = "anthropic";
    expect((await getConfig()).json().data.inferenceMode).toBe("hosted");
  });

  it("never leaks a secret-shaped value in the body", async () => {
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    process.env["AUTH_MODE"] = "local";
    const body = JSON.stringify((await getConfig()).json());
    // The body has exactly the three documented fields and nothing secret-shaped.
    expect(body).not.toMatch(/secret|token|password|key|infisical/i);
  });
});
