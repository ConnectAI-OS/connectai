// M4 pass integration. Against a throwaway pgvector/pgvector:pg16 with migrations + manual indexes,
// seed a derived brain (an unanswered inbound thread + a quiet previously-active thread, both with
// the M4 direction signal + breadcrumbs), run runInsightPass, and assert:
//   1. exactly one unanswered_email + one quiet_thread Insight exist, each proposedAction === null,
//      SURFACED by reading the Insight table directly (NO query call) -- the "without the user
//      querying" proof;
//   2. re-running adds ZERO new rows (idempotent dedupe);
//   3. advancing a thread's lastMessageAt into a new day bucket (a new message) and re-running DOES
//      add a fresh card (the materially-changed condition re-surfaces).
//
// Hermetic: no Ollama, no Anthropic. The detectors are deterministic over the seeded Episode rows.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { runInsightPass } from "../../src/application/insights/run-insight-pass.js";

const CONTAINER_NAME = `connectai-m4pass-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55461;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let workspaceId: string;
let connectionId: string;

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

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-06-02T12:00:00Z");

async function seedThread(args: {
  externalId: string;
  direction: "INBOUND" | "OUTBOUND";
  messageCount: number;
  occurredAt: Date;
}): Promise<void> {
  await runWithWorkspace(workspaceId, () =>
    prisma.episode.create({
      data: {
        workspaceId,
        connectionId,
        provider: "GMAIL",
        externalId: args.externalId,
        kind: "EMAIL_THREAD",
        occurredAt: args.occurredAt,
        lastMessageDirection: args.direction,
        messageCount: args.messageCount,
        breadcrumb: {
          provider: "GMAIL",
          externalId: args.externalId,
          permalink: `https://mail.google.com/mail/u/0/#all/${args.externalId}`,
        },
        synthesizedAt: new Date(),
      },
    }),
  );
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

  const ws = await prisma.workspace.create({ data: { name: "M4 Pass WS" } });
  workspaceId = ws.id;
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  connectionId = conn.id;

  // An unanswered inbound thread (last message inbound, 30h old): fires unanswered_email.
  await seedThread({ externalId: "thread-unanswered", direction: "INBOUND", messageCount: 2, occurredAt: new Date(NOW.getTime() - 30 * HOUR) });
  // A quiet previously-active thread (owner sent last, 7 days old, >1 message): fires quiet_thread.
  await seedThread({ externalId: "thread-quiet", direction: "OUTBOUND", messageCount: 3, occurredAt: new Date(NOW.getTime() - 7 * DAY) });
  // A fresh inbound thread (2h old): fires NEITHER (the conservative floor).
  await seedThread({ externalId: "thread-fresh", direction: "INBOUND", messageCount: 1, occurredAt: new Date(NOW.getTime() - 2 * HOUR) });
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

describe("M4 insight pass (integration)", () => {
  it("produces exactly one unanswered_email + one quiet_thread, each with NO proposedAction", async () => {
    const result = await runInsightPass({ workspaceId, now: NOW, deps: { prisma } });
    expect(result.insightsCreated).toBe(2);
    expect(result.byType).toEqual({ unanswered_email: 1, quiet_thread: 1 });

    // Surfaced WITHOUT a query call: read the Insight table directly.
    const insights = await runWithWorkspace(workspaceId, () =>
      prisma.insight.findMany({
        where: { workspaceId },
        select: { insightType: true, observation: true, pillar: true, proposedAction: { select: { id: true } } },
        orderBy: { insightType: "asc" },
      }),
    );
    expect(insights.map((i) => i.insightType).sort()).toEqual(["quiet_thread", "unanswered_email"]);
    // READ-ONLY: NO ProposedAction on any card.
    for (const ins of insights) {
      expect(ins.proposedAction).toBeNull();
    }
    // B1: each card carries its detector's business pillar.
    const pillarByType = Object.fromEntries(insights.map((i) => [i.insightType, i.pillar]));
    expect(pillarByType["unanswered_email"]).toBe("SALES");
    expect(pillarByType["quiet_thread"]).toBe("OPS");
  });

  it("is idempotent: a re-run on the unchanged brain adds ZERO new rows", async () => {
    const before = await runWithWorkspace(workspaceId, () => prisma.insight.count({ where: { workspaceId } }));
    const result = await runInsightPass({ workspaceId, now: NOW, deps: { prisma } });
    expect(result.insightsCreated).toBe(0);
    expect(result.insightsSkippedDuplicate).toBe(2);
    const after = await runWithWorkspace(workspaceId, () => prisma.insight.count({ where: { workspaceId } }));
    expect(after).toBe(before);
  });

  it("re-surfaces a fresh card when a new message advances lastMessageAt into a new day bucket", async () => {
    const before = await runWithWorkspace(workspaceId, () => prisma.insight.count({ where: { workspaceId } }));
    // A new inbound message arrives on the unanswered thread the next day (advances occurredAt). The
    // brain-sinks re-sync would do this; we simulate the durable effect directly.
    await runWithWorkspace(workspaceId, () =>
      prisma.episode.updateMany({
        where: { workspaceId, externalId: "thread-unanswered" },
        data: { occurredAt: new Date(NOW.getTime() + 1 * DAY) },
      }),
    );
    // Run the pass at a clock past the new message so it still qualifies as unanswered (> 24h old).
    const later = new Date(NOW.getTime() + 3 * DAY);
    const result = await runInsightPass({ workspaceId, now: later, deps: { prisma } });
    // A NEW unanswered_email card (new day bucket) is created; the quiet thread may also advance, but
    // at minimum the materially-changed unanswered thread re-surfaces.
    expect(result.insightsCreated).toBeGreaterThanOrEqual(1);
    const after = await runWithWorkspace(workspaceId, () => prisma.insight.count({ where: { workspaceId } }));
    expect(after).toBeGreaterThan(before);
  });
});
