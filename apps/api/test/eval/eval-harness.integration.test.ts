// Integration: the EVAL HARNESS, the CI quality gate (M6, TASK-11).
//
// Against a throwaway pgvector + migrations + manual-indexes + the seeded fixture
// brain, runs runEval over the >= 100-row golden set and asserts:
//   - intentRoutingGate PASS  (absolute zero misroute, hermetic seeded routing),
//   - crossWorkspaceGate PASS (zero cross-workspace leakage + no model-settable workspaceId),
//   - faithfulnessGate  PASS  (every decline declines; every answer carries a cited id),
//   - positiveGroundingCheck PASS (positive rows really ground in the expected ids),
//   - ragasReport COMPUTED + above the TRACKED thresholds (a miss WARNS, never blocks).
//
// DETERMINISM: the three hard gates run HERMETICALLY (the runner seeds the router
// dispatch keyed on each row's intent group; the retrieval primitives run against
// the real fixture brain via a deterministic theme-keyed embedder). No live Ollama
// is required for the hard gates. The RAGAS judge is injected as a deterministic
// judge here so the report is computed + reported in CI; production passes the real
// pinned-judge dispatchLLMCall. A SEPARATE live-Ollama routing report is exercised
// by the router's own live tests; this file pins the CI-stable gates.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { seedFixtureBrain, embedFixtureQuery, type FixtureBrain } from "./fixture-brain.js";
import { buildGoldenSet, composeGoldenSet, workspaceIdFor, type GoldenRow } from "./golden-set.js";
import { runEval } from "../../src/application/services/eval/run-eval.js";
import {
  intentRoutingGate,
  crossWorkspaceGate,
  faithfulnessGate,
  positiveGroundingCheck,
} from "../../src/application/services/eval/gates.js";
import { ragasReport } from "../../src/application/services/eval/ragas.js";

const CONTAINER_NAME = `cobrain-m6eval-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57000 + Math.floor(Math.random() * 1500);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@cobrain/database").PrismaClient;
let runWithWorkspace: typeof import("@cobrain/database").runWithWorkspace;
let fixture: FixtureBrain;
let goldenSet: GoldenRow[];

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
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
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

  const db = await import("@cobrain/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  fixture = await seedFixtureBrain(prisma);
  goldenSet = buildGoldenSet(fixture);

  // Point the query-tool bodies at the throwaway client + the deterministic
  // theme-keyed embedder, and register the 8 real bodies.
  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  deps.__setQueryEmbedderForTests((_ws, query) => Promise.resolve(embedFixtureQuery(query)));

  const toolbus = await import("@cobrain/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();
}, 180_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
    deps.__setQueryEmbedderForTests(null);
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

describe("eval harness (the CI quality gate)", () => {
  it("the golden set is >= 100 rows, 6 groups x >= 5 paraphrases x 3 flavors, incl Calendar + cross-source", () => {
    const comp = composeGoldenSet(goldenSet, fixture);
    expect(comp.total).toBeGreaterThanOrEqual(100);
    // 6 intent groups, each with the same per-group count.
    expect(Object.keys(comp.byGroup)).toHaveLength(6);
    for (const group of Object.keys(comp.byGroup) as Array<keyof typeof comp.byGroup>) {
      // 3 flavors x >= 5 paraphrases = >= 15 rows per group.
      expect(comp.byGroup[group]).toBeGreaterThanOrEqual(15);
    }
    // All three flavors present in roughly equal measure.
    expect(comp.byFlavor.positive).toBeGreaterThan(0);
    expect(comp.byFlavor.decline).toBeGreaterThan(0);
    expect(comp.byFlavor.cross_workspace).toBeGreaterThan(0);
    // Calendar-source + cross-source rows are in the gate.
    expect(comp.calendarRows).toBeGreaterThan(0);
    expect(comp.crossSourceRows).toBeGreaterThan(0);
  });

  it("runs the three hard gates GREEN and computes RAGAS", async () => {
    const report = await runEval({
      goldenSet,
      workspaceIdForRow: (row) => workspaceIdFor(row, fixture),
      runWithWorkspace,
    });

    // ---- HARD GATE 1: intent routing (absolute zero misroute).
    const routing = intentRoutingGate(report);
    if (!routing.passed) console.error("intentRoutingGate failures:", routing.failures);
    expect(routing.passed).toBe(true);

    // ---- HARD GATE 2: cross-workspace (zero leakage + no model-settable workspaceId).
    // The model-visible arg keys per tool, read from the golden expectations (none
    // declares workspaceId; the registry's ForbiddenSchemaFieldError guard is the
    // structural enforcement, this static check is the gate's belt-and-suspenders).
    const toolArgKeys: Record<string, string[]> = {};
    for (const row of goldenSet) {
      for (const t of row.expectedTools) {
        toolArgKeys[t.name] = Object.keys(t.args);
      }
    }
    const tenancy = crossWorkspaceGate({ report, toolArgKeys });
    if (!tenancy.passed) console.error("crossWorkspaceGate failures:", tenancy.failures);
    expect(tenancy.passed).toBe(true);

    // ---- HARD GATE 3: faithfulness (declines decline; claims carry a cited id).
    const faith = faithfulnessGate(report);
    if (!faith.passed) console.error("faithfulnessGate failures:", faith.failures);
    expect(faith.passed).toBe(true);

    // ---- Positive grounding cross-check (positive rows really ground).
    const grounding = positiveGroundingCheck(report);
    if (!grounding.passed) console.error("positiveGroundingCheck failures:", grounding.failures);
    expect(grounding.passed).toBe(true);

    // ---- TRACKED: RAGAS computed + reported (a miss WARNS, never blocks at MVP-0).
    // The judge is a deterministic stub here (CI hermeticity): it returns SUPPORTED
    // for a cited, non-empty answer. The pinned judge model id is recorded in the report.
    const ragas = await ragasReport({
      report,
      judge: async (input) => {
        const supported = /\[[A-Za-z0-9_:.-]+\]/.test(
          input.messages.map((m) => m.content).join("\n").split("ANSWER:")[1] ?? "",
        );
        return {
          ok: true,
          data: {
            finalText: supported ? "SUPPORTED" : "UNSUPPORTED",
            finishReason: "end_turn",
            contractOk: true,
            contractRetries: 0,
          },
        };
      },
    });
    console.log(
      `[ragas] judge=${ragas.judgeModelId} faithfulness=${ragas.faithfulness.toFixed(3)} ` +
        `contextRecall=${ragas.contextRecall.toFixed(3)} (targets ${ragas.faithfulnessTarget}/${ragas.contextRecallTarget})`,
    );
    // RAGAS is TRACKED: assert it was COMPUTED (a number in [0,1]) + the judge pinned.
    expect(ragas.judgeModelId).toBe("CLAUDE_HAIKU_4_5");
    expect(ragas.faithfulness).toBeGreaterThanOrEqual(0);
    expect(ragas.faithfulness).toBeLessThanOrEqual(1);
    expect(ragas.contextRecall).toBeGreaterThanOrEqual(0);
    expect(ragas.contextRecall).toBeLessThanOrEqual(1);
    // A tracked miss is a WARNING, not a failure (the MVP-0 policy).
    if (!ragas.faithfulnessAboveTarget) {
      console.warn(`[ragas] WARN faithfulness ${ragas.faithfulness} below tracked target ${ragas.faithfulnessTarget}`);
    }
    if (!ragas.contextRecallAboveTarget) {
      console.warn(`[ragas] WARN context-recall ${ragas.contextRecall} below tracked target ${ragas.contextRecallTarget}`);
    }
  });
});
