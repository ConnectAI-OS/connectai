// OPTIONAL live-Ollama integration test (FIX-3 + FIX-4). SKIPPED cleanly unless a
// local Ollama is reachable at OLLAMA_BASE_URL (default http://localhost:11434)
// AND carries the mxbai-embed-large + a chat model. When it is up, it proves the
// two "does it actually work" promises that the hermetic theme-keyed stub CANNOT:
//
//   FIX-3 (real semantic recall): the shipping-delays chunk is embedded through
//     the REAL embed() chokepoint (Ollama mxbai-embed-large), and a query that
//     shares NO keyword with it ("logistics frustration") still surfaces it via
//     the DENSE leg of hybridSearch. The hermetic theme-keyed test
//     (hybrid-tenancy / router) remains the CI gate for the plumbing; this proves
//     a genuine embedding semantically relates the query to the chunk.
//
//   FIX-4 (real routing): the REAL CLASSIFIER_SYSTEM prompt, routed through the
//     REAL dispatchLLMCall (live Ollama chat model), selects the expected tool
//     (lookup_policy) for one representative policy question.
//
// Real semantic-recall QUALITY (a zero-misroute / recall@k bar) is an M6 eval
// concern, NOT this test: this is a single "it actually works end to end" smoke.
//
// HERMETIC STORAGE: a throwaway pgvector container holds the Chunk/Embedding the
// real vector is written into; hybridSearch runs against a factory client bound
// to it. The embed() budget gate reads the @connectai/database singleton, which we
// point at the same throwaway DB (and seed a no-limit workspace into) so the
// chokepoint runs unmocked. If the singleton was already bound to another file's
// (now-torn-down) DB in the shared singleFork process, we detect the budget read
// failing and SKIP rather than fail.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AppContext } from "../../src/application/context.js";

const CONTAINER_NAME = `connectai-m2real-pg-${randomUUID().slice(0, 8)}`;
const PG_PORT = 58000 + Math.floor(Math.random() * 900);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_test?schema=public`;
const OLLAMA_BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";

let prismaFactory: import("@connectai/database").PrismaClient;
let runWithWorkspace: typeof import("@connectai/database").runWithWorkspace;
let dispatchQueryTool: typeof import("../../src/application/services/query/tool-bus-binding.js").dispatchQueryTool;
let routeAndAnswer: typeof import("../../src/application/services/query/router.js").routeAndAnswer;
let workspaceId = "";
let liveReady = false;
let skipReason = "";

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

async function ollamaUp(): Promise<{ ok: boolean; hasEmbed: boolean; hasChat: boolean }> {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { ok: false, hasEmbed: false, hasChat: false };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const names = (data.models ?? []).map((m) => m.name ?? "");
    return {
      ok: true,
      hasEmbed: names.some((n) => n.startsWith("mxbai-embed-large")),
      hasChat: names.some((n) => n.startsWith("qwen3.5")),
    };
  } catch {
    return { ok: false, hasEmbed: false, hasChat: false };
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
  const ol = await ollamaUp();
  if (!ol.ok) {
    skipReason = "Ollama unreachable";
    return;
  }
  if (!ol.hasEmbed || !ol.hasChat) {
    skipReason = "Ollama is up but mxbai-embed-large and/or qwen3.5 are not pulled";
    return;
  }

  // Route inference at the local Ollama provider (text + embeddings).
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  process.env["DATABASE_URL"] = DB_URL;
  process.env["NODE_ENV"] = "test";

  sh(
    `docker run --rm -d --name ${CONTAINER_NAME} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_test ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  await waitForPostgres();
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema ../../packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file ../../packages/database/prisma/manual-indexes.sql --schema ../../packages/database/prisma/schema.prisma`,
  );

  const db = await import("@connectai/database");
  prismaFactory = db.createPrismaClient(DB_URL);
  runWithWorkspace = db.runWithWorkspace;

  // Seed a workspace + the shipping-delays chunk, with the REAL embed() vector.
  const inference = await import("@connectai/inference");
  const ws = await prismaFactory.workspace.create({ data: { name: "RealEmbed" } });
  workspaceId = ws.id;

  // The embed() budget gate reads the @connectai/database SINGLETON. Make the
  // singleton's view carry this workspace (null budgets = no limit). If the
  // singleton is bound to this throwaway DB the factory create above already
  // sufficed; if it is bound elsewhere (shared singleFork), create it there too.
  // A failure to reach the singleton DB means we cannot run the budget gate
  // cleanly: record it and SKIP.
  try {
    await db.prisma.workspace.upsert({
      where: { id: ws.id },
      update: {},
      create: { id: ws.id, name: "RealEmbed" },
    });
  } catch (e) {
    skipReason = `singleton budget DB unreachable: ${e instanceof Error ? e.message : String(e)}`;
    return;
  }

  const connectorType = await prismaFactory.connectorType.create({
    data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" },
  });
  const conn = await prismaFactory.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: connectorType.id, status: "READY", config: {} },
  });
  const episode = await prismaFactory.episode.create({
    data: {
      workspaceId: ws.id,
      connectionId: conn.id,
      provider: "GMAIL",
      externalId: "real-thread-ship",
      kind: "EMAIL_THREAD",
      occurredAt: new Date("2026-05-10T10:00:00Z"),
      breadcrumb: { provider: "GMAIL", externalId: "real-thread-ship", permalink: "https://example.test/gmail/real-thread-ship" },
      coverageState: "RECENT_WINDOW",
    },
  });
  // S3 governed-raw: held as durable rawText (the retrieval substrate); the real
  // embedding is tagged embeddingSource='raw' so semantic_search's raw-only legs
  // surface it.
  const rawText =
    "The customer is unhappy with repeated shipping delays on their recent order.";
  const chunk = await prismaFactory.chunk.create({
    data: {
      workspaceId: ws.id,
      episodeId: episode.id,
      rawText,
      derivedText: rawText,
      breadcrumb: { provider: "GMAIL", externalId: "real-thread-ship", permalink: "https://example.test/gmail/real-thread-ship" },
      tokenCount: rawText.split(/\s+/).length,
    },
  });

  // REAL embed() of the chunk's raw text through the chokepoint (Ollama).
  const embedded = await inference.embed({ workspaceId: ws.id, texts: [rawText], model: "OLLAMA_EMBED" });
  if (!embedded.ok) {
    skipReason = `real embed() failed (${embedded.error.code}): ${embedded.error.message}`;
    return;
  }
  const vector = embedded.data.vectors[0]!;
  const literal = `[${vector.join(",")}]`;
  await prismaFactory.$executeRaw`
    INSERT INTO "Embedding" ("id", "workspaceId", "chunkId", "vector", "model", "embeddingSource", "createdAt")
    VALUES (${"emb_" + chunk.id}, ${ws.id}, ${chunk.id}, ${literal}::vector, ${embedded.data.model}, 'raw', now())
  `;

  // Point the query-tool bodies at the factory client; the query embedder is the
  // REAL embed() path (NOT a theme stub) so semantic_search exercises real recall.
  const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(prismaFactory);
  deps.__setQueryEmbedderForTests(async (wsId, query) => {
    const r = await inference.embed({ workspaceId: wsId, texts: [query], model: "OLLAMA_EMBED" });
    if (!r.ok) throw new Error(`query embed failed: ${r.error.code}`);
    return r.data.vectors[0]!;
  });

  const toolbus = await import("@connectai/tool-bus");
  const tools = await import("../../src/application/services/query/tools/index.js");
  toolbus.__resetRegistryForTests();
  tools.registerQueryToolBodies();

  dispatchQueryTool = (await import("../../src/application/services/query/tool-bus-binding.js")).dispatchQueryTool;
  routeAndAnswer = (await import("../../src/application/services/query/router.js")).routeAndAnswer;
  liveReady = true;
}, 240_000);

afterAll(async () => {
  try {
    const deps = await import("../../src/application/services/query/tools/runtime-deps.js");
    deps.__setQueryPrismaForTests(null);
    deps.__setQueryEmbedderForTests(null);
  } catch {
    /* ignore */
  }
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
  try {
    if (prismaFactory) await prismaFactory.$disconnect();
  } catch {
    /* ignore */
  }
  try {
    sh(`docker stop ${CONTAINER_NAME}`);
  } catch {
    /* ignore */
  }
});

describe("real-embedding + real-routing (live Ollama; skipped when down)", () => {
  it("FIX-3: semantic_search finds the shipping-delays chunk for a NO-shared-keyword query via real embeddings", async (c) => {
    if (!liveReady) {
      console.log(`[real-embedding] SKIP: ${skipReason}`);
      c.skip();
      return;
    }
    const ctx = ctxFor(workspaceId);
    const result = await runWithWorkspace(workspaceId, () =>
      dispatchQueryTool(ctx, "semantic_search", { query: "logistics frustration", topK: 8 }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const passages = ((result.data as Record<string, unknown>)["passages"] ?? []) as Array<{ text: string }>;
    // "logistics frustration" shares NO literal token with the chunk text, so a
    // lexical-only match would be empty; the REAL dense embedding must surface it.
    expect(passages.length).toBeGreaterThanOrEqual(1);
    expect(passages.some((p) => /shipping delays/i.test(p.text))).toBe(true);
  }, 120_000);

  it("FIX-4: the REAL classifier prompt routes a policy question to lookup_policy via live dispatchLLMCall", async (c) => {
    if (!liveReady) {
      console.log(`[real-routing] SKIP: ${skipReason}`);
      c.skip();
      return;
    }
    // Drive the REAL router (real CLASSIFIER_SYSTEM through real dispatchLLMCall)
    // and assert the executed plan went to lookup_policy. We observe the routed
    // tool by tapping dispatchQueryTool indirectly: the router declines with
    // lookup_policy's no-grounding (no policy seeded), but the KEY assertion is
    // that the classifier selected lookup_policy. We capture that via a spy on
    // the bus binding by re-importing and wrapping is intrusive; instead assert
    // the classifier output directly through the router's public path is not
    // exposed, so we re-run just the classification leg through dispatchLLMCall.
    const inference = await import("@connectai/inference");
    const router = await import("../../src/application/services/query/router.js");
    // Build the SAME classifier prompt the router uses, over the fixed vocab.
    const classification = await inference.dispatchLLMCall({
      workspaceId,
      system: router.__CLASSIFIER_SYSTEM_FOR_TESTS,
      messages: [{ role: "user", content: "What is our refund policy?\n\nReturn the JSON tool plan:" }],
      kind: "query",
      maxTokens: 512,
    });
    expect(classification.ok).toBe(true);
    if (!classification.ok) return;
    const text = classification.data.finalText;
    // The model may wrap JSON in prose/fences; extract the first object.
    const fenced = text.replace(/```json|```/gi, "");
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    const plan = JSON.parse(fenced.slice(start, end + 1)) as { steps?: Array<{ tool?: string }> };
    const tools = (plan.steps ?? []).map((s) => s.tool);
    expect(tools).toContain("lookup_policy");
  }, 120_000);
});
