// M4 tenancy integration. Seed workspace A with a qualifying thread and workspace B with none; run
// the pass for A then for B; assert workspace B has ZERO insights and workspace A's insight is not
// visible under B's scope. Workspace B never sees workspace A's insight (SR-2, the F1 invariant
// carried through the server job).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { runInsightPass } from "../../src/application/insights/run-insight-pass.js";

const CONTAINER_NAME = `connectai-m4tenancy-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55462;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceA: string;
let workspaceB: string;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

const NOW = new Date("2026-06-02T12:00:00Z");
const HOUR = 60 * 60 * 1000;

async function connectionFor(workspaceId: string, connectorTypeId: string): Promise<string> {
  const conn = await prisma.connection.create({
    data: { workspaceId, connectorTypeId, status: "READY", config: {} },
  });
  return conn.id;
}

beforeAll(async () => {
  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();

  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  const a = await prisma.workspace.create({ data: { name: "Tenant A" } });
  const b = await prisma.workspace.create({ data: { name: "Tenant B" } });
  workspaceA = a.id;
  workspaceB = b.id;
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await connectionFor(workspaceA, ct.id);
  // Workspace B has a connection but NO qualifying thread.
  await connectionFor(workspaceB, ct.id);

  // A qualifying unanswered inbound thread, ONLY in workspace A.
  await runWithWorkspace(workspaceA, () =>
    prisma.episode.create({
      data: {
        workspaceId: workspaceA,
        connectionId: connA,
        provider: "GMAIL",
        externalId: "a-thread-1",
        kind: "EMAIL_THREAD",
        occurredAt: new Date(NOW.getTime() - 30 * HOUR),
        lastMessageDirection: "INBOUND",
        messageCount: 2,
        breadcrumb: { provider: "GMAIL", externalId: "a-thread-1" },
        synthesizedAt: new Date(),
      },
    }),
  );
}, 180_000);

afterAll(async () => {
  try {
    if (prisma) await prisma.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("M4 insight pass tenancy (integration)", () => {
  it("workspace B sees ZERO of workspace A's insights", async () => {
    const a = await runInsightPass({ workspaceId: workspaceA, now: NOW, deps: { prisma } });
    expect(a.insightsCreated).toBe(1);

    const b = await runInsightPass({ workspaceId: workspaceB, now: NOW, deps: { prisma } });
    expect(b.insightsCreated).toBe(0);

    // Under B's scope, A's insight is not visible.
    const bInsights = await runWithWorkspace(workspaceB, () =>
      prisma.insight.findMany({ where: { workspaceId: workspaceB }, select: { id: true } }),
    );
    expect(bInsights).toHaveLength(0);

    // A's insight exists and is scoped to A.
    const aInsights = await runWithWorkspace(workspaceA, () =>
      prisma.insight.findMany({ where: { workspaceId: workspaceA }, select: { workspaceId: true } }),
    );
    expect(aInsights).toHaveLength(1);
    expect(aInsights[0]!.workspaceId).toBe(workspaceA);
  });
});
