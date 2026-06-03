// POST /tool-requests integration tests. Public (authRequired:false) marketing
// lead-capture. Valid body -> 200 envelope + a persisted row; invalid body -> 400
// validation envelope; no auth header required. No em dashes (CLAUDE.md).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

const CONTAINER_NAME = `cobrain-toolreq-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55473;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_toolreq?schema=public`;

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

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_toolreq ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  const { buildServer } = await import("../../src/index.js");
  app = buildServer(prisma);
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  try { sh(`docker rm -f ${CONTAINER_NAME}`); } catch { /* ignore */ }
});

describe("POST /tool-requests", () => {
  it("accepts a valid body, persists a row, requires no auth", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tool-requests",
      payload: { tool: "Linear", url: "https://linear.app", email: "owner@example.com" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, data: { ok: true } });

    const rows = await prisma.toolRequest.findMany({ where: { tool: "Linear" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe("owner@example.com");
    expect(rows[0]?.url).toBe("https://linear.app");
  });

  it("accepts a valid body with no url (url optional)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tool-requests",
      payload: { tool: "HubSpot", email: "a@b.com" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("rejects a missing email with a 400 validation envelope", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tool-requests",
      payload: { tool: "Asana" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("validation_failed");
  });

  it("rejects a malformed email", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tool-requests",
      payload: { tool: "Asana", email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a missing tool", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/tool-requests",
      payload: { email: "a@b.com" },
    });
    expect(res.statusCode).toBe(400);
  });
});
