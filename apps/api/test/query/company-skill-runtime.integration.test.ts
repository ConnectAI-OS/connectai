import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { seedBrain, embedQueryForSeed, type SeededBrain } from "../fixtures/brain-seed.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-company-skill-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 57500 + Math.floor(Math.random() * 1000);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let routeAndAnswer: typeof import("../../src/application/services/query/router.js").routeAndAnswer;
let depsModule: typeof import("../../src/application/services/query/tools/runtime-deps.js");
let loadActiveEngineeringAgentSkillConfig: typeof import("../../src/application/services/company-skills/runtime.js").loadActiveEngineeringAgentSkillConfig;
let seeded: SeededBrain;

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

async function waitForPostgres(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (true) {
    try {
      sh(`docker exec ${CONTAINER_NAME} pg_isready -U postgres`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres did not become ready within 60s");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId },
    now: new Date("2026-06-17T12:00:00Z"),
  };
}

function composeAnswer(text: string): string {
  const match = text.match(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]+)/);
  if (!match) return "INSUFFICIENT_EVIDENCE";
  return `${match[2]} [${match[1]}]`;
}

function makeDeps(seenSystems: string[]): import("../../src/application/services/query/router.js").RouterDeps {
  return {
    dispatchLLM: async (input) => {
      seenSystems.push(input.system);
      if (input.system.includes("LOOP MODE")) {
        const transcript = input.messages.map((message) => message.content).join("\n");
        if (transcript.includes("BEGIN EVIDENCE")) {
          return {
            ok: true,
            data: {
              finalText: JSON.stringify({ intent: "answer" }),
              finishReason: "end_turn",
              contractOk: true,
              contractRetries: 0,
            },
          };
        }
        return {
          ok: true,
          data: {
            finalText: JSON.stringify({
              intent: "trivial",
              steps: [{ tool: "semantic_search", args: {} }],
            }),
            finishReason: "end_turn",
            contractOk: true,
            contractRetries: 0,
          },
        };
      }

      const transcript = input.messages.map((message) => message.content).join("\n");
      return {
        ok: true,
        data: {
          finalText: composeAnswer(transcript),
          finishReason: "end_turn",
          contractOk: true,
          contractRetries: 0,
        },
      };
    },
  };
}

async function seedActiveCompanySkill(workspaceId: string): Promise<void> {
  const skill = await prisma.companySkill.create({
    data: {
      workspaceId,
      slug: "sales-router",
      displayName: "Sales Router",
      sourceKind: "manual",
      sourceUrl: "https://example.test/company-skills/sales-router.json",
    },
  });

  await prisma.companySkillRevision.create({
    data: {
      workspaceId,
      companySkillId: skill.id,
      revisionNumber: 1,
      status: "approved",
      sourceKind: "manual",
      manifest: {
        queryRouter: {
          classifierInstructions: ["inactive-routing"],
          composeInstructions: ["inactive-compose"],
        },
      },
    },
  });

  const activeRevision = await prisma.companySkillRevision.create({
    data: {
      workspaceId,
      companySkillId: skill.id,
      revisionNumber: 2,
      status: "active",
      sourceKind: "manual",
      manifest: {
        queryRouter: {
          classifierInstructions: ["active-routing"],
          composeInstructions: ["active-compose"],
        },
      },
    },
  });

  await prisma.companySkill.update({
    where: { id: skill.id },
    data: { activeRevisionId: activeRevision.id },
  });
}

async function seedActiveEngineeringAgentSkill(workspaceId: string): Promise<void> {
  const skill = await prisma.companySkill.create({
    data: {
      workspaceId,
      slug: "engineering-agent",
      displayName: "Engineering Agent",
      sourceKind: "manual",
      sourceUrl: "https://example.test/company-skills/engineering-agent.json",
    },
  });

  const activeRevision = await prisma.companySkillRevision.create({
    data: {
      workspaceId,
      companySkillId: skill.id,
      revisionNumber: 1,
      status: "active",
      sourceKind: "manual",
      manifest: {
        kind: "engineering-agent",
        runtime: {
          kind: "factory-contract-ref",
          contractRef:
            "planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md",
          requiredImplementationSkill: "/specToProvenPR",
          reviewMustReachZeroFindings: true,
          testsAndCiMustBeGreen: true,
          humanMergeRequired: true,
        },
      },
    },
  });

  await prisma.companySkill.update({
    where: { id: skill.id },
    data: { activeRevisionId: activeRevision.id },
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

  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  seeded = await seedBrain(prisma);
  await seedActiveCompanySkill(seeded.acme.workspaceId);
  await seedActiveEngineeringAgentSkill(seeded.acme.workspaceId);

  depsModule = await import("../../src/application/services/query/tools/runtime-deps.js");
  depsModule.__setQueryPrismaForTests(prisma);
  depsModule.__setQueryEmbedderForTests((_workspaceId, query) =>
    Promise.resolve(embedQueryForSeed(query)),
  );

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  routeAndAnswer = (await import("../../src/application/services/query/router.js")).routeAndAnswer;
  loadActiveEngineeringAgentSkillConfig = (
    await import("../../src/application/services/company-skills/runtime.js")
  ).loadActiveEngineeringAgentSkillConfig;
}, 180_000);

afterAll(async () => {
  try {
    depsModule.__setQueryPrismaForTests(null);
    depsModule.__setQueryEmbedderForTests(null);
  } catch {
    // ignore
  }
  try {
    await prisma?.$disconnect();
  } catch {
    // ignore
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    // ignore
  }
});

describe("company-skill runtime overlay", () => {
  it("applies only the active revision overlay to the query router", async () => {
    const seenSystems: string[] = [];
    const result = await runWithWorkspace(seeded.acme.workspaceId, () =>
      routeAndAnswer(
        ctxFor(seeded.acme.workspaceId),
        "Is there any logistics frustration from a customer?",
        { deps: makeDeps(seenSystems) },
      ),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);

    const loopSystem = seenSystems.find((system) => system.includes("LOOP MODE"));
    const composeSystem = seenSystems.find((system) =>
      system.includes("Answer the owner's question using ONLY the numbered EVIDENCE provided"),
    );

    expect(loopSystem).toContain("active-routing");
    expect(loopSystem).not.toContain("inactive-routing");
    expect(composeSystem).toContain("active-compose");
    expect(composeSystem).not.toContain("inactive-compose");
  });

  it("reloads the active overlay from persisted state with a fresh prisma client", async () => {
    const db = await import("@connectai/database");
    const freshClient = db.createPrismaClient(DB_URL);
    depsModule.__setQueryPrismaForTests(freshClient);

    try {
      const seenSystems: string[] = [];
      const result = await runWithWorkspace(seeded.acme.workspaceId, () =>
        routeAndAnswer(
          ctxFor(seeded.acme.workspaceId),
          "Is there any logistics frustration from a customer?",
          { deps: makeDeps(seenSystems) },
        ),
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const loopSystem = seenSystems.find((system) => system.includes("LOOP MODE"));
      const composeSystem = seenSystems.find((system) =>
        system.includes("Answer the owner's question using ONLY the numbered EVIDENCE provided"),
      );

      expect(loopSystem).toContain("active-routing");
      expect(composeSystem).toContain("active-compose");
    } finally {
      await freshClient.$disconnect();
      depsModule.__setQueryPrismaForTests(prisma);
    }
  });

  it("resolves the active engineering-agent factory contract ref from persisted state", async () => {
    const current = await loadActiveEngineeringAgentSkillConfig(
      seeded.acme.workspaceId,
      prisma,
    );

    expect(current.overlays).toContainEqual({
      slug: "engineering-agent",
      displayName: "Engineering Agent",
      revisionNumber: 1,
      contractRef:
        "planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md",
      requiredImplementationSkill: "/specToProvenPR",
      reviewMustReachZeroFindings: true,
      testsAndCiMustBeGreen: true,
      humanMergeRequired: true,
    });

    const db = await import("@connectai/database");
    const freshClient = db.createPrismaClient(DB_URL);
    try {
      const reloaded = await loadActiveEngineeringAgentSkillConfig(
        seeded.acme.workspaceId,
        freshClient,
      );
      expect(reloaded.overlays).toContainEqual({
        slug: "engineering-agent",
        displayName: "Engineering Agent",
        revisionNumber: 1,
        contractRef:
          "planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md",
        requiredImplementationSkill: "/specToProvenPR",
        reviewMustReachZeroFindings: true,
        testsAndCiMustBeGreen: true,
        humanMergeRequired: true,
      });
    } finally {
      await freshClient.$disconnect();
    }
  });
});
