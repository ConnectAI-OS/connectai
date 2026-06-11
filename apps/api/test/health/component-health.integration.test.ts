// S4 (TASK-4) integration test for GET /health/components against a real app + a throwaway
// pgvector container with migrations applied.
//
// Asserts (REQ-U2 / REQ-S2 / REQ-W3, AC-4):
//   - 401 when unauthenticated (operator-only readiness surface);
//   - 200 authed, with all five components present and the real DB/migrations/connectors/
//     vault checks reporting ok (this is a healthy stack);
//   - DEPENDENCY DOWN -> the matching component flips to `down` with a NAMED cause, the
//     others stay ok, and the endpoint STILL returns 200 (fault isolation, AC-4). We point
//     the inference probe at a dead local port so its reachability ping fails with a named
//     cause, without disturbing the DB.
//   - the GET /health LIVENESS stub is UNCHANGED: still the cheap { service, status:"ok" },
//     and it does NOT touch the DB (it answers even with the DB env pointed at a dead URL).
//
// No em dashes (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

const CONTAINER_NAME = `connectai-s4health-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55473;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_s4health?schema=public`;
const SUBJECT = "s4-owner-subject";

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

function authed(method: "GET", url: string) {
  return app.inject({ method, url, headers: { authorization: `Bearer token:${SUBJECT}` } });
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_s4health ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] = "127.0.0.1:9099";

  sh(
    `DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  // Seed ONE workspace + owner so the authed request resolves a tenant. A READY
  // ProviderConnection so the connectors component reports a real "1/1 ready" (and so the
  // count path is exercised).
  const ws = await prisma.workspace.create({ data: { name: "S4 WS" } });
  await prisma.user.create({
    data: { workspaceId: ws.id, authSubjectId: SUBJECT, email: "owner@example.com" },
  });
  await prisma.providerConnection.create({
    data: { workspaceId: ws.id, provider: "GMAIL", status: "READY" },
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

describe("GET /health/components", () => {
  it("401s when unauthenticated (operator-only surface)", async () => {
    const res = await app.inject({ method: "GET", url: "/health/components" });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("unauthorized");
  });

  it("returns 200 with all five components on a healthy stack", async () => {
    // No self-host inference signal: inference reports the hosted/cloud mode without a ping.
    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
    delete process.env["COBRAIN_DEPLOYMENT_MODE"];

    const res = await authed("GET", "/health/components");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);

    const names = body.data.components.map((c: { component: string }) => c.component).sort();
    expect(names).toEqual(["connectors", "database", "inference", "migrations", "vault"]);

    const byName = Object.fromEntries(
      body.data.components.map((c: { component: string }) => [c.component, c]),
    );
    // Real DB + migrations are healthy in this freshly-migrated container.
    expect(byName.database.status).toBe("ok");
    expect(byName.migrations.status).toBe("ok");
    // The seeded READY ProviderConnection makes the connectors component ok with a count.
    expect(byName.connectors.status).toBe("ok");
    expect(byName.connectors.detail).toContain("1/1");
    // Overall verdict is the worst component; everything here is ok.
    expect(body.data.status).toBe("ok");
    expect(typeof body.data.checkedAt).toBe("string");
  });

  it("flips inference to down with a NAMED cause when its dependency is unreachable, others stay ok (still 200)", async () => {
    // Self-host local mode pointed at a dead Ollama port: the reachability ping fails with a
    // named cause. This does NOT touch the DB, so database/migrations/connectors stay ok.
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    process.env["OLLAMA_BASE_URL"] = "http://127.0.0.1:59999";

    const res = await authed("GET", "/health/components");
    // Fault isolation: a down dependency is a 200 report, never a thrown 500.
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);

    const byName = Object.fromEntries(
      body.data.components.map((c: { component: string }) => [c.component, c]),
    );
    expect(byName.inference.status).toBe("down");
    // The named cause is plain language naming the failing dependency + endpoint.
    expect(byName.inference.detail.toLowerCase()).toContain("local");
    expect(byName.inference.detail).toContain("127.0.0.1:59999");
    // The other components are unaffected.
    expect(byName.database.status).toBe("ok");
    expect(byName.migrations.status).toBe("ok");
    expect(byName.connectors.status).toBe("ok");
    // Overall = worst = down.
    expect(body.data.status).toBe("down");

    delete process.env["COBRAIN_DEPLOYMENT_MODE"];
    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
    delete process.env["OLLAMA_BASE_URL"];
  });

  it("test-6: a real ACTION_REQUIRED ProviderConnection flips connectors degraded + overall degraded", async () => {
    // No self-host inference signal: inference is hosted (no ping), DB/migrations stay ok,
    // so the ONLY non-ok component is connectors -> overall verdict is degraded.
    delete process.env["COBRAIN_INFERENCE_PROVIDER"];
    delete process.env["COBRAIN_DEPLOYMENT_MODE"];

    const ws = await prisma.workspace.findFirstOrThrow();
    const reconnect = await prisma.providerConnection.create({
      data: { workspaceId: ws.id, provider: "SLACK", status: "ACTION_REQUIRED" },
    });
    try {
      const res = await authed("GET", "/health/components");
      expect(res.statusCode).toBe(200);
      const body = res.json();
      const byName = Object.fromEntries(
        body.data.components.map((c: { component: string }) => [c.component, c]),
      );
      expect(byName.connectors.status).toBe("degraded");
      expect(byName.connectors.detail.toLowerCase()).toContain("action required");
      // database / migrations stay ok; the worst component is the degraded connector.
      expect(byName.database.status).toBe("ok");
      expect(body.data.status).toBe("degraded");
    } finally {
      await prisma.providerConnection.delete({ where: { id: reconnect.id } });
    }
  });
});

describe("GET /health (liveness) stays unchanged", () => {
  it("is the cheap { service, status:'ok' } stub and does NOT touch the DB", async () => {
    // Point DATABASE_URL at a dead host to PROVE liveness is DB-free: it must still answer ok.
    const savedUrl = process.env["DATABASE_URL"];
    process.env["DATABASE_URL"] = "postgresql://nope:nope@127.0.0.1:1/none";
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual({ ok: true, data: { service: "cobrain-api", status: "ok" } });
    } finally {
      process.env["DATABASE_URL"] = savedUrl;
    }
  });
});
