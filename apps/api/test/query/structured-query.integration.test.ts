// Integration: the structured_query tool, end to end through the bus, against a
// real pgvector DB with the q_* views applied.
//
// It proves the whole Stage 1c wiring:
//   1. a count spec dispatched through dispatchQueryTool returns the EXACT count
//      of matching rows, cross-checked against an INDEPENDENT prisma.count;
//   2. the SAME spec dispatched for workspace B returns B's count (NOT A's),
//      proving the GUC (app.workspace_id) isolation holds through the real tool
//      path (the q_* views are fail-closed on the per-transaction GUC);
//   3. an unsupported spec (bad source) returns a TYPED decline, never a thrown
//      error or a leaked compiler message.
//
// DB setup mirrors synthesis-pipeline.integration.test.ts (throwaway pgvector,
// migrate deploy, manual-indexes.sql) PLUS manual-views.sql (the tool queries
// q_* views). The tool body reads its prisma via __setQueryPrismaForTests so the
// throwaway client is what runs (the production singleton is never touched).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  __setQueryPrismaForTests,
} from "../../src/application/services/query/tools/runtime-deps.js";
import { registerQueryToolBodies } from "../../src/application/services/query/tools/index.js";
import { dispatchQueryTool } from "../../src/application/services/query/tool-bus-binding.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-sq-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 55449;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let wsA: string;
let wsB: string;

// wsA: N GMAIL episodes in 2026 + M GMAIL episodes in 2025; wsB: a DIFFERENT count.
const N_2026 = 5;
const M_2025 = 3;
const WSB_2026 = 2;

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

function makeCtx(workspaceId: string): AppContext {
  return {
    requestId: `req-${randomUUID().slice(0, 8)}`,
    actor: { userId: "user-1", workspaceId },
  } as AppContext;
}

async function seedEpisode(
  workspaceId: string,
  connectionId: string,
  externalId: string,
  occurredAt: Date,
): Promise<void> {
  await prisma.episode.create({
    data: {
      workspaceId,
      connectionId,
      provider: "GMAIL",
      externalId,
      kind: "EMAIL_THREAD",
      occurredAt,
      breadcrumb: { provider: "GMAIL", externalId, permalink: `https://x/${externalId}` },
    },
  });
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
  // The tool queries the q_* views, so apply them too (apps/api tests inline the applies).
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-views.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  // Point the tool body at the throwaway client (the singleton is never touched).
  __setQueryPrismaForTests(prisma);
  // Register the real bodies so dispatchQueryTool resolves structured_query.
  registerQueryToolBodies();

  const a = await prisma.workspace.create({ data: { name: "SQ WS A" } });
  const b = await prisma.workspace.create({ data: { name: "SQ WS B" } });
  wsA = a.id;
  wsB = b.id;

  const ct = await prisma.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const connA = await prisma.connection.create({
    data: { workspaceId: wsA, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  const connB = await prisma.connection.create({
    data: { workspaceId: wsB, connectorTypeId: ct.id, status: "READY", config: {} },
  });

  // wsA: N GMAIL in 2026, M GMAIL in 2025.
  for (let i = 0; i < N_2026; i++) {
    await seedEpisode(wsA, connA.id, `a-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  for (let i = 0; i < M_2025; i++) {
    await seedEpisode(wsA, connA.id, `a-2025-${i}`, new Date(`2025-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  // wsB: a DIFFERENT count of 2026 GMAIL episodes.
  for (let i = 0; i < WSB_2026; i++) {
    await seedEpisode(wsB, connB.id, `b-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }

  // wsA: ONE BrainFact whose factKey is the literal date-shaped string
  // '2026-01-01'. The date-on-TEXT-column regression test asserts a REAL
  // non-empty text=text comparison matches it (proving the cast is correctly
  // ABSENT on a TEXT column AND the comparison actually works).
  await prisma.brainFact.create({
    data: {
      workspaceId: wsA,
      factKey: "2026-01-01",
      kind: "CONTEXT",
      statement: "derived",
      confidence: 0.9,
      validFrom: new Date("2026-01-01T00:00:00Z"),
      breadcrumb: {},
    },
  });
}, 180_000);

afterAll(async () => {
  __setQueryPrismaForTests(null);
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

function aggCount(data: unknown): number {
  const d = (data ?? {}) as Record<string, unknown>;
  const citations = (d["citations"] as { id: string; statement: string }[]) ?? [];
  const agg = citations.find((c) => c.id === "sq_agg");
  expect(agg).toBeDefined();
  // statement folds the query context in and ends with ": <n>", e.g.
  // "count of episodes where provider = GMAIL, occurredAt on or after 2026-01-01: 12".
  const m = /:\s*(\d+)\s*$/.exec(agg!.statement);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

describe("structured_query (integration, GUC-scoped through the bus)", () => {
  it("counts 2026 GMAIL episodes for wsA, matching an independent prisma.count", async () => {
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const toolCount = aggCount(result.data);

    // The sq_agg statement carries the query context (the GMAIL bridge the compose
    // model needs to map "episodes" to the owner's "emails" question).
    const citations = (result.data as Record<string, unknown>)["citations"] as {
      id: string;
      statement: string;
    }[];
    const aggStatement = citations.find((c) => c.id === "sq_agg")!.statement;
    expect(aggStatement).toContain("count of episodes");
    expect(aggStatement).toContain("provider = GMAIL");

    const independent = await prisma.episode.count({
      where: {
        workspaceId: wsA,
        provider: "GMAIL",
        occurredAt: { gte: new Date("2026-01-01") },
      },
    });
    expect(toolCount).toBe(N_2026);
    expect(toolCount).toBe(independent);
  });

  it("returns wsB's count for a wsB ctx, NOT wsA's (GUC isolation through the real tool path)", async () => {
    const result = await dispatchQueryTool(makeCtx(wsB), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "GMAIL" }],
      timeRange: { field: "occurredAt", from: "2026-01-01" },
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const toolCount = aggCount(result.data);
    const independentB = await prisma.episode.count({
      where: {
        workspaceId: wsB,
        provider: "GMAIL",
        occurredAt: { gte: new Date("2026-01-01") },
      },
    });
    expect(toolCount).toBe(WSB_2026);
    expect(toolCount).toBe(independentB);
    // The isolation proof: wsB's count is NOT wsA's count.
    expect(toolCount).not.toBe(N_2026);
  });

  it("an eq on a TEXT column with a date-shaped value does NOT throw / leak (in-SQL cast regression)", async () => {
    // Regression: before the fix, the runner sniffed ANY ISO-date-shaped param
    // and coerced it to a Date, so `{field:'factKey', op:'eq', value:'2026-01-01'}`
    // bound a timestamp against a TEXT column and Postgres threw
    // `operator does not exist: text = timestamptz`, surfacing as a raw
    // DISPATCH_INFRA_FAILURE leak. The cast now lives in SQL gated to DATE
    // columns only, so a date-shaped value on a TEXT column stays text=text.
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "facts",
      filters: [{ field: "factKey", op: "eq", value: "2026-01-01" }],
      aggregate: { fn: "count" },
    });
    // It MUST be an ok result (a real citation over the seeded BrainFact),
    // NEVER a thrown DISPATCH_INFRA_FAILURE.
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const serialized = JSON.stringify(result.data);
    // No raw PG error text anywhere in the returned value.
    expect(serialized).not.toContain("operator does not exist");
    expect(serialized).not.toContain("timestamp");

    const d = result.data as Record<string, unknown>;
    // wsA has a seeded BrainFact whose factKey is the literal '2026-01-01', so
    // this is a REAL non-empty text=text comparison: it MUST match (count >= 1),
    // proving the cast is correctly absent on a TEXT column AND the comparison
    // works (not merely "does not throw against an empty table").
    expect(d["declined"]).not.toBe(true);
    const count = aggCount(result.data);
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it("a valid spec with no matching rows returns the empty-result no-grounding decline", async () => {
    // A VALID spec (compiles cleanly) over a seeded workspace, but provider
    // SLACK has zero rows seeded -> the rows.length===0 branch fires with the
    // empty-result detail (DISTINCT from the compile-decline detail). Note: a
    // bare count(*) always returns ONE row (count 0), so to exercise the
    // empty-result branch the spec must be a NON-aggregate projection (which
    // yields zero rows when nothing matches).
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      source: "episodes",
      filters: [{ field: "provider", op: "eq", value: "SLACK" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("no-grounding");
    expect(String(d["detail"])).toBe(
      "No matching data in your connected sources.",
    );
    // Distinct from the compile-decline detail.
    expect(String(d["detail"])).not.toBe(
      "I could not turn that into a supported query.",
    );
  });

  it("an unsupported spec (bad source) returns a TYPED decline, not a thrown error / leak", async () => {
    const result = await dispatchQueryTool(makeCtx(wsA), "structured_query", {
      // The schema rejects an off-enum source at the bus boundary, so a value
      // that PASSES the schema but the compiler still declines is harder to
      // hit. Use a filter field that is not in the allowlist: the schema admits
      // any string field, but the compiler declines it (allowlist miss).
      source: "episodes",
      filters: [{ field: "not_a_real_column", op: "eq", value: "x" }],
      aggregate: { fn: "count" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const d = result.data as Record<string, unknown>;
    expect(d["declined"]).toBe(true);
    expect(d["reason"]).toBe("no-grounding");
    // The decline detail is the generic typed message, NEVER the compiler's
    // offending-string error text.
    expect(String(d["detail"])).toBe("I could not turn that into a supported query.");
    expect(String(d["detail"])).not.toContain("not_a_real_column");
    expect(Array.isArray(d["citations"])).toBe(true);
    expect((d["citations"] as unknown[]).length).toBe(0);
  });
});
