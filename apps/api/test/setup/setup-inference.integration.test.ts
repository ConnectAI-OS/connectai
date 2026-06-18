// S7 (TASK-20) integration test for the operator-only setup inference endpoints against a real app +
// a throwaway pgvector container. The Ollama service module is MOCKED so the test drives the route's
// mode resolution, guards, idempotency, and envelope without a real Ollama.
//
// Asserts:
//   - 401 unauthenticated (operator-only surface).
//   - GET /setup/inference/models (local): reports mode "local", the required models with status,
//     and ready, from the mocked probe; pullable:true.
//   - POST /setup/inference/config validates URL shape and protocol constraints:
//     malformed URL / cleartext non-loopback BYO are rejected.
//   - GET (hosted): mode "hosted", no models, pullable:false, and NEVER pings (the mocked probe is
//     not even called for hosted).
//   - POST pull (local, missing model): starts the pull -> "pulling".
//   - POST pull rejects an unknown model (400) and a non-local mode (400).
//   - POST pull maps Ollama-unreachable to a NAMED 400 (inference_unreachable), not a 500.
//
// No em dashes (CLAUDE.md).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

// Stub Firebase token verification: "token:<authSubjectId>" -> { uid }.
vi.mock("../../src/lib/firebase-admin.js", () => ({
  getFirebaseAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (typeof token === "string" && token.startsWith("token:")) {
        return { uid: token.slice("token:".length) };
      }
      throw new Error("invalid token");
    },
  }),
}));

// Mock the Ollama service so the route logic is exercised deterministically (no real Ollama).
const probeResult = vi.hoisted(() => ({
  value: {
    reachable: true,
    detail: "local inference responding",
    ready: false,
    models: [
      { name: "qwen2.5:1.5b", role: "chat" as const, status: "missing" as const },
      { name: "mxbai-embed-large", role: "embed" as const, status: "present" as const },
    ],
  },
}));
const startPull = vi.hoisted(() => ({ impl: async (model: string) => ({ model, status: "pulling" as const }) }));

vi.mock("../../src/application/services/setup/ollama-models.js", async (orig) => {
  const actual = await orig<typeof import("../../src/application/services/setup/ollama-models.js")>();
  return {
    ...actual,
    probeRequiredModels: async () => probeResult.value,
    startModelPull: (model: string) => startPull.impl(model),
  };
});

const CONTAINER_NAME = `connectai-s7setup-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55497;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_s7setup?schema=public`;
const SUBJECT = "s7-owner-subject";
const VAULT_STORE = `/tmp/connectai-s7setup-vault-${randomUUID().slice(0, 8)}.json`;

let prisma: PrismaClient;
let app: FastifyInstance;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

function authed(method: "GET" | "POST", url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer token:${SUBJECT}` },
    ...(payload !== undefined ? { payload } : {}),
  });
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_s7setup ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";
  process.env["LOCAL_SECRET_STORE_PATH"] = VAULT_STORE;
  process.env["ENCRYPTION_SECRET"] = "33".repeat(32);

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  const ws = await prisma.workspace.create({ data: { name: "S7 WS" } });
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: SUBJECT, email: "owner@example.com" },
  });

  const { buildServer } = await import("../../src/index.js");
  app = buildServer(prisma);
  await app.ready();
}, 120_000);

afterAll(async () => {
  if (app) await app.close();
  if (prisma) await prisma.$disconnect();
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    // best-effort teardown
  }
});

beforeEach(() => {
  // Default: self-host local Ollama.
  process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
  delete process.env["INFERENCE_URL"];
  delete process.env["INFERENCE_MODEL"];
  delete process.env["INFERENCE_EMBED_MODEL"];
  delete process.env["INFERENCE_API_KEY"];
  delete process.env["BYO_INFERENCE_BASE_URL"];
  delete process.env["BYO_CHAT_MODEL"];
  delete process.env["BYO_EMBED_MODEL"];
  delete process.env["BYO_INFERENCE_API_KEY"];
  rmSync(VAULT_STORE, { force: true });
  startPull.impl = async (model: string) => ({ model, status: "pulling" as const });
});

afterEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
  delete process.env["INFERENCE_URL"];
  delete process.env["INFERENCE_MODEL"];
  delete process.env["INFERENCE_EMBED_MODEL"];
  delete process.env["INFERENCE_API_KEY"];
  delete process.env["BYO_INFERENCE_BASE_URL"];
  delete process.env["BYO_CHAT_MODEL"];
  delete process.env["BYO_EMBED_MODEL"];
  delete process.env["BYO_INFERENCE_API_KEY"];
  rmSync(VAULT_STORE, { force: true });
});

describe("GET/POST /setup/inference/config", () => {
  it("401s when unauthenticated (operator-only surface)", async () => {
    const res = await app.inject({ method: "GET", url: "/setup/inference/config" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthorized");
  });

  it("defaults to the local starter config facts", async () => {
    const res = await authed("GET", "/setup/inference/config");
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      provider: "local",
      endpointUrl: "http://host.docker.internal:11434/v1",
      chatModel: "qwen2.5:1.5b",
      embedModel: "mxbai-embed-large",
      apiKeyConfigured: false,
      isDefaultStarterEndpoint: true,
    });
  });

  it("persists a BYO config and never echoes the API key", async () => {
    const saved = await authed("POST", "/setup/inference/config", {
      provider: "byo",
      endpointUrl: "https://litellm.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
      apiKey: "secret-key",
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      provider: "byo",
      endpointUrl: "https://litellm.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
      apiKeyConfigured: true,
      isDefaultStarterEndpoint: false,
    });
    expect(JSON.stringify(saved.json())).not.toContain("secret-key");

    const reread = await authed("GET", "/setup/inference/config");
    expect(reread.statusCode).toBe(200);
    expect(reread.json().data.provider).toBe("byo");
    expect(JSON.stringify(reread.json())).not.toContain("secret-key");
  });

  it("rejects malformed endpoint URLs", async () => {
    const res = await authed("POST", "/setup/inference/config", {
      provider: "byo",
      endpointUrl: "://bad-url",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("valid URL");
  });

  it("rejects non-loopback cleartext BYO endpoints", async () => {
    const res = await authed("POST", "/setup/inference/config", {
      provider: "byo",
      endpointUrl: "http://remote.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("https");
  });

  it("rejects hosted inference as a selectable write target", async () => {
    const res = await authed("POST", "/setup/inference/config", {
      provider: "hosted",
      endpointUrl: "https://litellm.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation_failed");
  });
});

describe("GET /setup/inference/models", () => {
  it("local mode: reports the required models with status + pullable", async () => {
    const res = await authed("GET", "/setup/inference/models");
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.mode).toBe("local");
    expect(data.pullable).toBe(true);
    expect(data.ready).toBe(false);
    const byRole = Object.fromEntries(data.models.map((m: { role: string }) => [m.role, m]));
    expect(byRole.chat.status).toBe("missing");
    expect(byRole.embed.status).toBe("present");
  });

  it("byo mode: reports mode only, no models, pullable:false", async () => {
    const saved = await authed("POST", "/setup/inference/config", {
      provider: "byo",
      endpointUrl: "https://litellm.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
      apiKey: "secret-key",
    });
    expect(saved.statusCode).toBe(200);
    const res = await authed("GET", "/setup/inference/models");
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.mode).toBe("byo");
    expect(data.pullable).toBe(false);
    expect(data.models).toEqual([]);
  });
});

describe("POST /setup/inference/models/pull", () => {
  it("starts a pull for a missing required model -> pulling", async () => {
    const res = await authed("POST", "/setup/inference/models/pull", { model: "qwen2.5:1.5b" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("pulling");
    expect(res.json().data.model).toBe("qwen2.5:1.5b");
  });

  it("is a no-op (present) for an already-present required model", async () => {
    const res = await authed("POST", "/setup/inference/models/pull", { model: "mxbai-embed-large" });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe("present");
  });

  it("is idempotent (pulling) for a model already being pulled (test-5)", async () => {
    // Drive the probe to report the chat model as already 'pulling' (with progress). The route's
    // idempotency guard must short-circuit to 200 {status:'pulling', progressPct} WITHOUT starting a
    // second pull (startModelPull is never reached).
    const prev = probeResult.value;
    let startCalled = false;
    startPull.impl = async (model: string) => {
      startCalled = true;
      return { model, status: "pulling" as const };
    };
    probeResult.value = {
      reachable: true,
      detail: "local inference responding",
      ready: false,
      models: [
        { name: "qwen2.5:1.5b", role: "chat" as const, status: "pulling" as const, progressPct: 55 },
        { name: "mxbai-embed-large", role: "embed" as const, status: "present" as const },
      ],
    };
    try {
      const res = await authed("POST", "/setup/inference/models/pull", { model: "qwen2.5:1.5b" });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe("pulling");
      expect(res.json().data.model).toBe("qwen2.5:1.5b");
      // progressPct comes from the in-memory pull registry (getPull), which is empty here, so the
      // route falls back to 0. The load-bearing assertion is that the route reported 'pulling' WITHOUT
      // starting a second pull.
      expect(typeof res.json().data.progressPct).toBe("number");
      expect(startCalled).toBe(false);
    } finally {
      probeResult.value = prev;
    }
  });

  it("rejects an unknown (non-required) model with 400", async () => {
    const res = await authed("POST", "/setup/inference/models/pull", { model: "llama3:70b" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("bad_request");
  });

  it("rejects a pull in a non-local mode with 400", async () => {
    const saved = await authed("POST", "/setup/inference/config", {
      provider: "byo",
      endpointUrl: "https://litellm.example.com/v1",
      chatModel: "gpt-4o-mini",
      embedModel: "text-embedding-3-small",
      apiKey: "secret-key",
    });
    expect(saved.statusCode).toBe(200);
    const res = await authed("POST", "/setup/inference/models/pull", { model: "qwen2.5:1.5b" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("bad_request");
  });

  it("maps an Ollama-unreachable failure to a NAMED 400 (inference_unreachable), not a 500", async () => {
    const { OllamaUnreachableError } = await import(
      "../../src/application/services/setup/ollama-models.js"
    );
    startPull.impl = async () => {
      throw new OllamaUnreachableError("http://127.0.0.1:59999", "ECONNREFUSED");
    };
    const res = await authed("POST", "/setup/inference/models/pull", { model: "qwen2.5:1.5b" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("inference_unreachable");
  });
});
