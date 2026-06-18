import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { registerConnectorRequestRoutes } from "../../src/routes/connector-requests.js";

const CONTAINER_NAME = `connectai-connectorreq-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55474;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/connectai_connectorreq?schema=public`;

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
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=connectai_connectorreq ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);

  app = Fastify();
  registerConnectorRequestRoutes(app, prisma);
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  try {
    sh(`docker rm -f ${CONTAINER_NAME}`);
  } catch {
    // ignore cleanup failures
  }
});

describe("POST /connector-requests", () => {
  it("persists a normalized accepted request with default internal workflow state", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "  Linear  ",
        officialUrl: "https://linear.app/",
        workEmail: "Owner@Example.com",
        primaryJobToBeDone: "Pull engineering issues into ConnectAI so we can ask what is blocked this week.",
        requestedAccessMode: "read_write",
        source: "saas_connections",
        exampleTaskOrQuestion: "Which projects are blocked on design review?",
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      data: {
        status: "accepted",
        dedupeState: "unique",
      },
    });

    const rows = await prisma.connectorRequest.findMany({ where: { providerSlug: "linear" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      displayName: "Linear",
      providerSlug: "linear",
      providerUrl: "https://linear.app",
      source: "SAAS_CONNECTIONS",
      deploymentMode: "SAAS",
      requestedAccessMode: "READ_WRITE",
      workEmail: "owner@example.com",
      status: "ACCEPTED",
      releaseState: "NOT_STARTED",
      dedupeKey: "linear:saas",
    });
  });

  it("dedupes near-identical requests by provider slug plus deployment context", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "Hub Spot",
        officialUrl: "https://hubspot.com",
        workEmail: "owner@example.com",
        primaryJobToBeDone: "Bring CRM activity into ConnectAI so account risk is visible before renewals.",
        requestedAccessMode: "read_only",
        source: "marketing",
        deploymentMode: "saas",
      },
    });
    const second = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "  hub   spot ",
        officialUrl: "https://hubspot.com/",
        workEmail: "second@example.com",
        primaryJobToBeDone: "Bring CRM activity into ConnectAI so account risk is visible before renewals.",
        requestedAccessMode: "read_only",
        source: "marketing",
        deploymentMode: "saas",
      },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const firstBody = first.json();
    const secondBody = second.json();
    expect(firstBody.data.dedupeState).toBe("unique");
    expect(secondBody.data.dedupeState).toBe("duplicate");
    expect(secondBody.data.requestId).toBe(firstBody.data.requestId);

    const rows = await prisma.connectorRequest.findMany({ where: { dedupeKey: "hub-spot:saas" } });
    expect(rows).toHaveLength(1);
  });

  it("rejects secret-like request context", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "Asana",
        officialUrl: "https://asana.com",
        workEmail: "owner@example.com",
        primaryJobToBeDone: "Track work in ConnectAI without making us paste sensitive values into triage.",
        requestedAccessMode: "read_only",
        source: "selfhost_connections",
        selfHostReplyContext: "token=shhh-dont-store-this",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
      },
    });
  });

  it("rejects tokenized documentation URLs and does not persist the request", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "Linear Secret Probe",
        officialUrl: "https://linear.app",
        workEmail: "owner@example.com",
        primaryJobToBeDone: "Pull engineering issues into ConnectAI so we can ask what is blocked this week.",
        requestedAccessMode: "read_only",
        source: "saas_connections",
        documentationUrl: "https://docs.example.com/private?token=shhh-dont-store-this",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
        details: [
          expect.objectContaining({
            path: "documentationUrl",
          }),
        ],
      },
    });

    const rows = await prisma.connectorRequest.findMany({ where: { providerSlug: "linear-secret-probe" } });
    expect(rows).toHaveLength(0);
  });

  it("rejects query-bearing provider URLs so persisted providerUrl stays canonical", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/connector-requests",
      payload: {
        toolName: "GitHub",
        officialUrl: "https://github.com/?token=shhh-dont-store-this",
        workEmail: "owner@example.com",
        primaryJobToBeDone: "Pull pull requests into ConnectAI so release blockers are grounded.",
        requestedAccessMode: "read_only",
        source: "marketing",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      ok: false,
      error: {
        code: "validation_failed",
        details: [
          expect.objectContaining({
            path: "officialUrl",
          }),
        ],
      },
    });

    const rows = await prisma.connectorRequest.findMany({ where: { providerSlug: "github" } });
    expect(rows).toHaveLength(0);
  });

  it("does not expose a requester-facing read route in PR 1", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/connector-requests/cr_123",
    });
    expect(res.statusCode).toBe(404);
  });
});
