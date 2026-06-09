// Integration: the FULL query ROUTER path answers "how many emails did I receive
// this year" with a REAL number via the new structured_query tool.
//
// This is the e2e proof that routeAndAnswer, end to end (classify -> bus dispatch
// -> structured_query -> compile DSL -> GUC-scoped SQL over the q_* views ->
// compose -> faithfulness gate), produces a grounded, non-declined answer whose
// cited evidence carries the workspace's OWN real 2026 GMAIL count, and that the
// SAME question for a second workspace reflects that second workspace's count
// (GUC isolation holds through the whole router path, not just the bare tool).
//
// DETERMINISM: the LLM chokepoint is injected (RouterDeps.dispatchLLM), exactly
// like router.integration.test.ts:
//   - the CLASSIFY call (system prompt contains "query ROUTER") returns a fixed
//     structured_query count plan;
//   - the COMPOSE call returns a sentence that cites [sq_agg]; the deterministic
//     faithfulness gate only requires the cited id to be in the returned set, so
//     the answer is accepted. The REAL number lands in the cited EVIDENCE the
//     router built from the live tool result (statement "episodes count: <n>"),
//     which is what we assert against an independent prisma.episode.count.
//
// DB setup mirrors structured-query.integration.test.ts: throwaway pgvector,
// migrate deploy, manual-indexes.sql, PLUS manual-views.sql (structured_query
// reads the q_* views). __setQueryPrismaForTests binds the throwaway client.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-sqrouter-pg-${randomUUID().slice(0, 8)}`;
// Randomized high port so a lingering `--rm` container from a prior run cannot
// collide in the shared singleFork process.
const PG_PORT = 57500 + Math.floor(Math.random() * 1500);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let routeAndAnswer: typeof import("../../src/application/services/query/router.js").routeAndAnswer;
let routerDeps: import("../../src/application/services/query/router.js").RouterDeps;
let wsA: string;
let wsB: string;

// wsA: N GMAIL episodes occurring in the CURRENT year (2026) + M in 2025; wsB: a
// DIFFERENT count of 2026 GMAIL episodes. The 2025 episodes prove the timeRange
// filter (from 2026-01-01) actually narrows: the count is N, not N + M.
const WSA_2026 = 7;
const WSA_2025 = 4;
const WSB_2026 = 3;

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

// The session-bound AppContext for a workspace (the controller derives this from
// the verified session; here we construct it directly).
function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId },
    now: new Date("2026-06-04T00:00:00Z"),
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

// The fixed structured_query count plan the classifier returns for the count
// question. It mirrors what a live model would emit under the provider-agnostic
// routing (S1): a bare count over episodes filtered on kind=EMAIL_THREAD (NOT a
// hardcoded provider), occurredAt from the start of the current year. workspaceId
// and the clock are NEVER in the plan (server-bound, SR-1).
const COUNT_PLAN = JSON.stringify({
  intent: "trivial",
  steps: [
    {
      tool: "structured_query",
      args: {
        source: "episodes",
        filters: [{ field: "kind", op: "eq", value: "EMAIL_THREAD" }],
        timeRange: { field: "occurredAt", from: "2026-01-01" },
        aggregate: { fn: "count" },
      },
    },
  ],
});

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
  // structured_query reads the q_* views, so apply them after the indexes.
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-views.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  // A FACTORY client bound to THIS throwaway DB (never the process-wide singleton,
  // which another file in the shared singleFork process may have bound elsewhere).
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  // Point the query-tool bodies at this factory client (the runtime-deps seam) so
  // the bus path reads the throwaway DB instead of the singleton.
  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  // Seed two workspaces with DISJOINT episode counts.
  const a = await prisma.workspace.create({ data: { name: "Router SQ WS A" } });
  const b = await prisma.workspace.create({ data: { name: "Router SQ WS B" } });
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

  // wsA: WSA_2026 GMAIL in the current year (2026) + WSA_2025 GMAIL in 2025.
  for (let i = 0; i < WSA_2026; i++) {
    await seedEpisode(wsA, connA.id, `a-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  for (let i = 0; i < WSA_2025; i++) {
    await seedEpisode(wsA, connA.id, `a-2025-${i}`, new Date(`2025-0${(i % 9) + 1}-15T10:00:00Z`));
  }
  // wsB: a DIFFERENT count of 2026 GMAIL episodes.
  for (let i = 0; i < WSB_2026; i++) {
    await seedEpisode(wsB, connB.id, `b-2026-${i}`, new Date(`2026-0${(i % 9) + 1}-15T10:00:00Z`));
  }

  // Inject a deterministic LLM dispatch into the router. The CLASSIFY call (its
  // system prompt carries "query ROUTER") returns the fixed structured_query
  // count plan; the COMPOSE call returns a sentence citing [sq_agg]. The compose
  // answer text is fixed, but the REAL number lands in the EVIDENCE the router
  // built from the live tool result, which we assert independently below.
  routerDeps = {
    dispatchLLM: async (input) => {
      if (input.system.includes("query ROUTER")) {
        return {
          ok: true,
          data: { finalText: COUNT_PLAN, finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      }
      // Compose: cite the returned [sq_agg] evidence id. The faithfulness gate
      // only requires the cited id to be in the returned set, so a fixed sentence
      // ending in [sq_agg] is accepted (no answer-side number parsing needed).
      return {
        ok: true,
        data: {
          finalText: "You received that many emails this year. [sq_agg]",
          finishReason: "end_turn",
          contractOk: true,
          contractRetries: 0,
        },
      };
    },
  };

  routeAndAnswer = (await import("../../src/application/services/query/router.js")).routeAndAnswer;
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

// Pull the integer count out of the surfaced [sq_agg] citation statement, which
// the structured_query tool renders as "episodes count: <n>".
function citedCount(citations: readonly { statement: string }[]): number {
  expect(citations.length).toBeGreaterThanOrEqual(1);
  const m = /:\s*(\d+)\s*$/.exec(citations[0]!.statement);
  expect(m).not.toBeNull();
  return Number(m![1]);
}

describe("structured_query via the full router (integration)", () => {
  it("answers 'how many emails did I receive this year' with wsA's real 2026 count, grounded on sq_agg", async () => {
    const ctx = ctxFor(wsA);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "how many emails did I receive this year", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;

    // NOT declined: the full router path grounded a confident answer.
    expect(r.declined).toBe(false);
    if (r.declined) return;

    // The answer cites the structured_query aggregate id.
    expect(r.answer).toContain("[sq_agg]");

    // The cited evidence carries wsA's REAL 2026 GMAIL count, independently
    // computed via prisma. The 2025 episodes are excluded by the timeRange.
    const independentA = await prisma.episode.count({
      where: { workspaceId: wsA, kind: "EMAIL_THREAD", occurredAt: { gte: new Date("2026-01-01") } },
    });
    expect(independentA).toBe(WSA_2026);
    expect(citedCount(r.citations)).toBe(WSA_2026);
  });

  it("answers with wsB's OWN count for a wsB ctx (GUC isolation holds through routeAndAnswer)", async () => {
    const ctx = ctxFor(wsB);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "how many emails did I receive this year", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;

    expect(r.declined).toBe(false);
    if (r.declined) return;
    expect(r.answer).toContain("[sq_agg]");

    const independentB = await prisma.episode.count({
      where: { workspaceId: wsB, kind: "EMAIL_THREAD", occurredAt: { gte: new Date("2026-01-01") } },
    });
    expect(independentB).toBe(WSB_2026);
    const countB = citedCount(r.citations);
    expect(countB).toBe(WSB_2026);
    // The isolation proof through the FULL router path: wsB's answer is NOT wsA's.
    expect(countB).not.toBe(WSA_2026);
  });
});
