// Integration: as_of coverage-decline texture across BOTH temporal axes (FIX-7).
//
// The as_of fact predicate gates on TRANSACTION time (`ingestedAt <= asOf`), so
// the coverage-decline floor must also consider the transaction-time axis, not
// only the valid-time (Episode.occurredAt) axis. During a backfill the earliest
// occurredAt can PRECEDE the earliest ingestedAt: an asOf in that gap returns an
// empty fact set from the predicate, which without the txn-floor guard would
// miscategorize "we hadn't learned anything yet" as "nothing was true then".
//
// This seeds a divergent-floor brain (earliest occurredAt 2026-01-01, earliest
// ingestedAt 2026-04-01) and asserts:
//   - asOf 2025-12-01 (before the valid-time floor) declines coverage-limit;
//   - asOf 2026-02-15 (AFTER occurredAt floor, BEFORE ingestedAt floor) ALSO
//     declines coverage-limit (the txn-floor guard), NOT an empty answer;
//   - asOf 2026-05-01 (after both floors) returns the fact (no decline).
//
// Hermetic: throwaway pgvector container; no Ollama, no embeddings (as_of is a
// relational read).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-m2asof-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 58900 + Math.floor(Math.random() * 90);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let dispatchQueryTool: typeof import("../../src/application/services/query/tool-bus-binding.js").dispatchQueryTool;
let workspaceId = "";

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
function ctxFor(ws: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId: ws },
    now: new Date("2026-06-01T00:00:00Z"),
  };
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

  // --- Divergent-floor brain: earliest OCCURRED 2026-01-01, earliest INGESTED
  // 2026-04-01 (a backfill landed an old episode, but the fact about it was only
  // learned in April).
  const ws = await prisma.workspace.create({ data: { name: "Backfill" } });
  workspaceId = ws.id;
  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const crumb = { provider: "GMAIL", externalId: "bf-1", permalink: "https://example.test/gmail/bf-1" };
  const ep = await prisma.episode.create({
    data: {
      workspaceId: ws.id,
      connectionId: conn.id,
      provider: "GMAIL",
      externalId: "bf-1",
      kind: "EMAIL_THREAD",
      occurredAt: new Date("2026-01-01T00:00:00Z"), // valid-time floor
      breadcrumb: crumb,
      coverageState: "BACKFILLED",
    },
  });
  const entity = await prisma.derivedEntity.create({
    data: {
      workspaceId: ws.id,
      entityKey: "bf-entity",
      kind: "CUSTOMER",
      attributes: {},
      status: "APPROVED",
      breadcrumb: crumb,
    },
  });
  await prisma.brainFact.create({
    data: {
      workspaceId: ws.id,
      factKey: "bf:fact",
      kind: "DECISION",
      statement: "The backfilled deal was in Discovery.",
      confidence: 0.9,
      validFrom: new Date("2026-01-01T00:00:00Z"),
      validTo: null,
      ingestedAt: new Date("2026-04-01T00:00:00Z"), // transaction-time floor
      expiredAt: null,
      status: "APPROVED",
      derivedEntityId: entity.id,
      episodeId: ep.id,
      breadcrumb: crumb,
    },
  });

  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  dispatchQueryTool = (await import("../../src/application/services/query/tool-bus-binding.js")).dispatchQueryTool;
}, 180_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
  } catch {
    /* ignore */
  }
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

async function asOf(instant: string): Promise<Record<string, unknown>> {
  const ctx = ctxFor(workspaceId);
  const result = await runWithWorkspace(workspaceId, () => dispatchQueryTool(ctx, "as_of", { asOf: instant }));
  expect(result.ok).toBe(true);
  return (result.ok ? result.data : {}) as Record<string, unknown>;
}

describe("as_of coverage decline across both temporal axes (FIX-7)", () => {
  it("declines coverage-limit BEFORE the valid-time floor", async () => {
    const d = await asOf("2025-12-01T00:00:00Z");
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("coverage-limit");
    // The earliest covered (valid-time) floor is surfaced.
    expect((d["earliestCovered"] as Date).toISOString?.() ?? d["earliestCovered"]).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("declines coverage-limit in the backfill GAP (after occurredAt floor, before ingestedAt floor) instead of an empty answer", async () => {
    const d = await asOf("2026-02-15T00:00:00Z");
    // Without the txn-floor guard this would be a NON-declined empty fact set
    // (miscategorizing "not learned yet" as "nothing was true then").
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("coverage-limit");
    // The decline surfaces the transaction-time floor (earliest ingestedAt).
    expect((d["earliestCovered"] as Date).toISOString?.() ?? d["earliestCovered"]).toBe(
      "2026-04-01T00:00:00.000Z",
    );
  });

  it("returns the fact (no decline) once asOf is past BOTH floors", async () => {
    const d = await asOf("2026-05-01T00:00:00Z");
    expect(d["declined"]).toBeUndefined();
    const facts = (d["facts"] ?? []) as Array<{ value: string }>;
    expect(facts.length).toBe(1);
    expect(facts[0]?.value).toMatch(/Discovery/);
  });
});
