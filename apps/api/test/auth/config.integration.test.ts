// Integration: GET /config is the unauthenticated runtime-config endpoint the SPA reads at load
// to learn how this instance authenticates (so auth mode is runtime, not a build-time VITE_*).
// Registered on a bare Fastify instance (no DB, no auth hook needed; the route is authRequired:false
// and reads only env). Proves the body shape + each field's env derivation, and that NO secret
// leaks into the body. No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerConfigRoute } from "../../src/routes/config.js";

const KEYS = [
  "AUTH_MODE",
  "PUBLIC_BASE_URL",
  "WEB_ORIGIN",
  "COBRAIN_DEPLOYMENT_MODE",
  "COBRAIN_INFERENCE_PROVIDER",
  "INFERENCE_URL",
  "INFERENCE_MODEL",
  "INFERENCE_EMBED_MODEL",
  "INFERENCE_API_KEY",
  "BYO_INFERENCE_BASE_URL",
  "BYO_CHAT_MODEL",
  "BYO_EMBED_MODEL",
  "BYO_INFERENCE_API_KEY",
] as const;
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

  it("reports inferenceMode=local for the self-host starter tuple, byo for a custom self-host endpoint, else hosted", async () => {
    process.env["WEB_ORIGIN"] = "https://app.example.com";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    expect((await getConfig()).json().data.inferenceMode).toBe("local");

    process.env["INFERENCE_URL"] = "https://litellm.example.com/v1";
    process.env["INFERENCE_MODEL"] = "gpt-4o-mini";
    process.env["INFERENCE_EMBED_MODEL"] = "text-embedding-3-small";
    expect((await getConfig()).json().data.inferenceMode).toBe("byo");

    delete process.env["COBRAIN_DEPLOYMENT_MODE"];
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
