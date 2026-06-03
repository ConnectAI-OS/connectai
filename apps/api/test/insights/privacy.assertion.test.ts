// M4 privacy assertion (BINDING, database.md section 2). Seed a brain with KNOWN raw fields (a
// subject, body, sender name, email address) that must NEVER appear durably, run the pass, and assert
// every Insight.observation / rationale the pass wrote contains 0 forbidden fields. Reuses M1's
// durable-write privacy assertion (assertNoForbiddenInsightFields), with the raw fields supplied so a
// leak would be caught. The deterministic template uses no raw input, so this is a regression gate.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { runInsightPass } from "../../src/application/insights/run-insight-pass.js";
import { assertNoForbiddenInsightFields } from "../privacy/durable-write-assertion.js";

const CONTAINER_NAME = `connectai-m4priv-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55463;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;
let connectionId: string;

// The RAW values that must NEVER appear in any durable Insight row.
const RAW_SUBJECT = "Q3 Renewal Proposal";
const RAW_BODY = "Hi team, can we lock in the annual renewal at the agreed rate before quarter end?";
const RAW_NAME = "Jane Doe";
const RAW_ADDRESS = "jane.doe@acme.example";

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
const DAY = 24 * HOUR;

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

  const ws = await prisma.workspace.create({ data: { name: "M4 Privacy WS" } });
  workspaceId = ws.id;
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionId = conn.id;

  // Seed two qualifying threads. The breadcrumb carries ONLY the allowed externalId + permalink; the
  // raw subject / body / name / address are NOT placed anywhere durable (they exist only in this test).
  await runWithWorkspace(workspaceId, async () => {
    await prisma.episode.create({
      data: {
        workspaceId, connectionId, provider: "GMAIL", externalId: "priv-thread-unanswered",
        kind: "EMAIL_THREAD", occurredAt: new Date(NOW.getTime() - 30 * HOUR),
        lastMessageDirection: "INBOUND", messageCount: 2,
        breadcrumb: { provider: "GMAIL", externalId: "priv-thread-unanswered" },
        synthesizedAt: new Date(),
      },
    });
    await prisma.episode.create({
      data: {
        workspaceId, connectionId, provider: "GMAIL", externalId: "priv-thread-quiet",
        kind: "EMAIL_THREAD", occurredAt: new Date(NOW.getTime() - 7 * DAY),
        lastMessageDirection: "OUTBOUND", messageCount: 3,
        breadcrumb: { provider: "GMAIL", externalId: "priv-thread-quiet" },
        synthesizedAt: new Date(),
      },
    });
  });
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

describe("M4 insight pass privacy (integration)", () => {
  it("writes 0 forbidden fields into any Insight observation / rationale", async () => {
    const result = await runInsightPass({ workspaceId, now: NOW, deps: { prisma } });
    expect(result.insightsCreated).toBe(2);

    // The gate: no raw body / subject / name / address (and no email anywhere) in any Insight row.
    await expect(
      assertNoForbiddenInsightFields({
        prisma,
        workspaceId,
        raw: {
          bodies: [RAW_BODY],
          subjects: [RAW_SUBJECT],
          names: [RAW_NAME],
          addresses: [RAW_ADDRESS],
        },
      }),
    ).resolves.toBeUndefined();
  });
});
