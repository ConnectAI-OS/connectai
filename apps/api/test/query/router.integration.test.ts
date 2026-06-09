// Integration: the query ROUTER over the seeded brain (TASK-9).
//
// Asserts the four headline routes + a decline, each grounded with citations +
// a freshness stamp:
//   (a) semantic-beats-keyword: "logistics frustration" routes to semantic_search
//       and returns the shipping-complaint passage a keyword search would miss;
//   (b) temporal: "what changed since <T>" -> whats_changed returns the deal
//       stage transition; "what was the stage as of <T-back>" -> as_of returns
//       the earlier (Negotiation) value, not the later Closed-Won value;
//   (c) policy: "what is our refund policy" -> lookup_policy returns the one
//       current-version ProceduralRecord;
//   (d) decline: an unanswerable question declines with texture, no fabrication,
//       and still carries the freshness/coverage stamp.
//
// DETERMINISM: the LLM chokepoint runner is stubbed (__setRunnerForTests) so the
// classifier returns a fixed plan keyed on the question and the composer echoes
// a grounded, citation-bearing answer built from the evidence ids in the prompt.
// The embed runner is stubbed (__setEmbedRunnerForTests) to theme-keyed vectors
// so the dense leg is deterministic. No Ollama, no Anthropic.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { seedBrain, embedQueryForSeed, type SeededBrain } from "../fixtures/brain-seed.js";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-m2router-pg-${randomUUID().slice(0, 8)}`;
// Randomized high port so a lingering `--rm` container from a prior run (whose
// docker stop has not fully released a fixed port yet) cannot collide in the
// shared singleFork process.
const PG_PORT = 56000 + Math.floor(Math.random() * 1500);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;

let prisma: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let routeAndAnswer: typeof import("../../src/application/services/query/router.js").routeAndAnswer;
let routerDeps: import("../../src/application/services/query/router.js").RouterDeps;
let seeded: SeededBrain;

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

// Build the session-bound AppContext for a workspace (the controller does this
// from the verified session; here we construct it directly).
function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: `req_${randomUUID().slice(0, 8)}`,
    actor: { userId: "usr_test", workspaceId },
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

  // Build a FACTORY client bound to THIS throwaway DB (cf-1: never depend on the
  // process-wide singleton's DATABASE_URL, which other test files in the shared
  // singleFork process may have bound elsewhere). Seed via it.
  const db = await import("@connectai/database");
  prisma = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;
  seeded = await seedBrain(prisma);

  // Point the query-tool bodies at this factory client + a deterministic
  // theme-keyed embedder (the runtime-deps test seam), so the bus path reads the
  // throwaway DB instead of the singleton. Register the 8 real bodies.
  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prisma);
  deps.__setQueryEmbedderForTests((_ws, query) => Promise.resolve(embedQueryForSeed(query)));

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  // Inject a deterministic LLM dispatch into the router (no budget gate, no DB,
  // no network). This decouples the router test from the inference singleton's
  // DATABASE_URL binding (which the shared singleFork process may have bound to
  // another file's throwaway DB). The classify call returns a fixed plan keyed on
  // the question; the compose call echoes a grounded, citation-bearing answer
  // built from the evidence ids in the prompt.
  routerDeps = {
    dispatchLLM: async (input) => {
      const text = input.messages.map((m) => m.content).join("\n");
      if (input.system.includes("query ROUTER")) {
        return {
          ok: true,
          data: { finalText: classifyPlan(text), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      }
      return {
        ok: true,
        data: { finalText: composeAnswer(text), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
      };
    },
  };

  routeAndAnswer = (await import("../../src/application/services/query/router.js")).routeAndAnswer;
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

// A deterministic classifier: map the question to a single-tool plan. Key ONLY
// on the question line (the prompt boilerplate "Return the JSON tool plan" must
// not influence routing).
function classifyPlan(text: string): string {
  const line = (text.match(/Question:\s*(.*)/i)?.[1] ?? text).toLowerCase();
  const q = line;
  if (/refund|policy/.test(q)) {
    return JSON.stringify({ intent: "trivial", steps: [{ tool: "lookup_policy", args: { topic: "refund" } }] });
  }
  if (/what changed|changed since/.test(q)) {
    return JSON.stringify({
      intent: "trivial",
      steps: [{ tool: "whats_changed", args: { since: "2026-04-20T00:00:00Z" } }],
    });
  }
  if (/before coverage|two years ago|in 2019|2026-02-01/.test(q)) {
    // An asOf BEFORE the seed's earliest covered date (earliest episode is
    // 2026-03-01), so the as_of tool returns a coverage-limit decline.
    return JSON.stringify({
      intent: "trivial",
      steps: [{ tool: "as_of", args: { asOf: "2026-02-01T00:00:00Z" } }],
    });
  }
  if (/as of|stage.*as of|what was/.test(q)) {
    return JSON.stringify({
      intent: "trivial",
      steps: [{ tool: "as_of", args: { asOf: "2026-04-20T00:00:00Z" } }],
    });
  }
  // Default + the semantic question: semantic_search.
  return JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: {} }] });
}

// A deterministic composer: build an answer citing the first evidence id, or
// signal INSUFFICIENT_EVIDENCE when the prompt carries no evidence.
function composeAnswer(text: string): string {
  const m = text.match(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]+)/);
  if (!m) return "INSUFFICIENT_EVIDENCE";
  return `${m[2]} [${m[1]}]`;
}

describe("query router (integration)", () => {
  it("(a) semantic-beats-keyword routes to semantic_search and grounds with a citation", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "Is there any logistics frustration from a customer?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    expect(r.declined).toBe(false);
    expect(r.citations.length).toBeGreaterThanOrEqual(1);
    // The cited statement is the derived shipping-complaint passage.
    expect(r.citations[0]?.statement).toMatch(/shipping delays/i);
    // Freshness stamp present, degraded to pending (M3 sync stamps absent).
    expect(r.freshness.label).toContain("as of last sync");
    expect(r.freshness.pending).toBe(true);
  });

  it("(b) temporal: whats_changed returns the deal-stage transition", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "What changed since the QBR?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    // The change cited the new (Closed Won) value.
    expect(result.data.citations.some((c) => /Closed Won/i.test(c.statement))).toBe(true);
    expect(result.data.freshness.label).toContain("as of last sync");
  });

  it("(b) temporal: as_of returns the earlier value valid at the past instant", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "What was the Initech deal stage as of mid April?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    // As of 2026-04-20 the deal was in Negotiation (the later Closed-Won fact
    // had not yet been ingested), so the citation is the Negotiation statement.
    expect(result.data.citations.some((c) => /Negotiation/i.test(c.statement))).toBe(true);
    expect(result.data.citations.some((c) => /Closed Won/i.test(c.statement))).toBe(false);
  });

  it("(c) policy: lookup_policy returns the one current refund policy", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "What is our refund policy?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.declined).toBe(false);
    expect(result.data.citations.some((c) => /refund within 30 days/i.test(c.statement))).toBe(true);
  });

  it("(d) as_of BEFORE the coverage floor declines with coverage-limit + the earliest covered date (acc. d / Q15)", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "What was the Initech deal stage two years ago?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    expect(r.declined).toBe(true);
    if (!r.declined) return;
    // The decline carries the coverage-limit texture, NOT a generic no-grounding
    // or an empty answer (which would read as "nothing was true then").
    expect(r.reason).toBe("coverage-limit");
    expect(r.citations).toHaveLength(0);
    // The coverage stamp carries the earliest covered date (2026-03-01), the
    // seed's earliest episode, not an empty/null floor.
    expect(r.coverage.earliestCovered).toBe("2026-03-01T00:00:00.000Z");
    // Still carries the freshness stamp.
    expect(r.freshness.label).toContain("as of last sync");
  });

  it("(d) decline: an unanswerable question declines with texture + freshness, no fabrication", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "Who won the 1998 world cup?", { deps: routerDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    expect(r.declined).toBe(true);
    if (!r.declined) return;
    expect(r.reason).toBe("no-grounding");
    expect(r.citations).toHaveLength(0);
    // The decline STILL carries the freshness/coverage stamp.
    expect(r.freshness.label).toContain("as of last sync");
    expect(r.coverage).toBeDefined();
  });

  it("(e) S3 faithfulness NEGATIVE CONTROL: a fabricated citation id (not in the returned set) is declined", async () => {
    const ctx = ctxFor(seeded.acme.workspaceId);
    // A router whose COMPOSE step fabricates a citation id that no tool returned
    // (the classify step still routes to semantic_search, which DOES return the
    // real raw chunk). The deterministic faithfulness gate must reject the
    // fabricated-id answer and decline rather than surface a plausible-but-uncited
    // claim. Classify reuses the real shared classifier; only compose fabricates.
    const fabricatingDeps: typeof routerDeps = {
      dispatchLLM: async (input) => {
        const text = input.messages.map((m) => m.content).join("\n");
        if (input.system.includes("query ROUTER")) {
          return {
            ok: true,
            data: { finalText: classifyPlan(text), finishReason: "end_turn", contractOk: true, contractRetries: 0 },
          };
        }
        // COMPOSE: cite an id that is NOT among the returned citations.
        return {
          ok: true,
          data: { finalText: "The customer is unhappy with shipping delays. [fct_FABRICATED_NOT_RETURNED]", finishReason: "end_turn", contractOk: true, contractRetries: 0 },
        };
      },
    };
    const result = await runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, "Is there any logistics frustration from a customer?", { deps: fabricatingDeps }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const r = result.data;
    // The gate caught the fabricated citation: this is a decline, not the answer.
    expect(r.declined).toBe(true);
    if (!r.declined) return;
    expect(r.reason).toBe("no-grounding");
    expect(r.answer).not.toContain("fct_FABRICATED_NOT_RETURNED");
  });
});
