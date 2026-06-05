// mock-loop-e2e: a TRUE end-to-end of the brain loop on a developer machine, with
// NO real provider OAuth and NO real Stripe, exercising REAL local Ollama.
//
// It stands up its own throwaway pgvector container (so it never touches your dev
// DB), seeds a MOCK connection (no OAuth), ingests a small corpus of fixture
// records through the REAL M3 sync pipeline wired to REAL Ollama (the same
// liveDispatch / liveEmbed the production loop-svc uses), then runs the
// deterministic insight pass. It asserts, at the DB layer, that Ollama actually
// derived the brain (facts, entities, summaries, 1024-dim embeddings) and that an
// insight fired, then prints the real counts and samples.
//
// What this closes: db:seed:demo writes facts straight to the DB (skips Ollama),
// and the M3 orchestration test stubs dispatch/embed (no Ollama). This harness is
// the missing middle: a MOCK connector feeding the REAL pipeline with REAL Ollama.
//
// The query/approve/ledger TAIL of the loop is already covered by the existing
// scripts/dev/functional-e2e.ts + ask.ts + approve.ts against a running dev:stack.
//
// Billing: BILLING_ENABLED is left UNSET (the kill-switch is OFF, the HN-launch
// state), and the harness asserts loopEntitled() is true with no subscription, so
// this run also proves the loop is gate-free when billing is off.
//
// Prereqs: docker + a local Ollama at :11434 with qwen3.5:latest and
// mxbai-embed-large pulled. Usage: npx tsx scripts/dev/mock-loop-e2e.ts
//
// No em dashes (CLAUDE.md).

// --- env MUST be set before importing @connectai/database (the prisma singleton
// and the F3 budget check both read process.env at import / first use) ----------
const PG_PORT = 55777;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_mockloop?schema=public`;
process.env["DATABASE_URL"] = DB_URL;
process.env["NODE_ENV"] = process.env["NODE_ENV"] ?? "development";
process.env["COBRAIN_INFERENCE_PROVIDER"] = process.env["COBRAIN_INFERENCE_PROVIDER"] ?? "ollama";
process.env["OLLAMA_MODEL"] = process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest";
process.env["OLLAMA_EMBED_MODEL"] = process.env["OLLAMA_EMBED_MODEL"] ?? "mxbai-embed-large";
// Leave BILLING_ENABLED unset on purpose (kill-switch OFF).

import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ok, type AppResult } from "@connectai/result";
import type { LakeRecord, ReadResult, ReadWindow } from "@connectai/connectors-core";

import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "../../apps/loop-svc/src/sync/sync-connection.js";
import { liveDispatch, liveEmbed, liveEmbedRaw, buildSyncStateRepo } from "../../apps/loop-svc/src/sync/live.js";
import { loopEntitled } from "../../apps/loop-svc/src/billing-gate.js";
import { buildBrainSinks } from "../../apps/api/src/application/services/ingest/brain-sinks.js";
import { runInsightPass } from "../../apps/api/src/application/insights/run-insight-pass.js";
import { recall } from "../../apps/api/src/application/services/retrieval/recall.js";

// ---------------------------------------------------------------------------
// Tiny test-report helpers.
// ---------------------------------------------------------------------------
let failures = 0;
function check(label: string, cond: boolean, detail = ""): void {
  const mark = cond ? "PASS" : "FAIL";
  if (!cond) failures++;
  console.log(`  [${mark}] ${label}${detail ? ` -> ${detail}` : ""}`);
}
function phase(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function sh(cmd: string): string {
  return execSync(cmd, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
}

// ---------------------------------------------------------------------------
// Mock connector read: a fixed corpus honoring the ReadWindow like the real
// connector (after / before / limit). The records carry DERIVED text plus, under
// GOVERNED-RAW (the default substrate, S3), a `rawChunks` payload so ingest writes
// durable Chunk.rawText + an embeddingSource='raw' embedding. That is what makes
// the raw-only recall layer queryable end to end. Records also carry the M4 thread
// metadata (direction + count) the insight detectors read. occurredAt serves as the
// Episode lastMessageAt, so an INBOUND record dated > 24h ago fires the
// unanswered-email detector.
// ---------------------------------------------------------------------------
interface MockRecordSpec {
  externalId: string;
  derived: string;
  /** The governed RAW body for this episode unit (the durable retrieval substrate). */
  raw: string;
  daysAgo: number;
  direction: "INBOUND" | "OUTBOUND";
  messageCount: number;
}

function buildRecord(spec: MockRecordSpec, now: number): LakeRecord {
  return {
    connectorId: "gmail",
    kind: "email.thread",
    derived: spec.derived,
    breadcrumb: {
      provider: "GMAIL",
      externalId: spec.externalId,
      permalink: `https://mail.google.com/mail/u/0/#all/${spec.externalId}`,
    },
    occurredAt: new Date(now - spec.daysAgo * 24 * 60 * 60 * 1000),
    participantsHash: `ph_${spec.externalId}`,
    lastMessageDirection: spec.direction,
    messageCount: spec.messageCount,
    // GOVERNED-RAW: one raw chunk per episode unit (a small fixture body fits in one
    // token window). Ingest persists it as Chunk.rawText + embeds over RAW.
    rawChunks: [{ text: spec.raw, seq: 0 }],
  };
}

function makeFixtureRead(corpus: LakeRecord[], historyId: string) {
  return async (window: ReadWindow): Promise<AppResult<ReadResult>> => {
    let records = [...corpus];
    if (window.after) {
      const after = window.after.getTime();
      records = records.filter((r) => (r.occurredAt ? r.occurredAt.getTime() >= after : true));
    }
    if (window.before) {
      const before = window.before.getTime();
      records = records.filter((r) => (r.occurredAt ? r.occurredAt.getTime() < before : false));
    }
    records.sort((a, b) => (b.occurredAt?.getTime() ?? 0) - (a.occurredAt?.getTime() ?? 0));
    if (window.limit !== undefined && window.limit > 0) records = records.slice(0, window.limit);
    return ok({ records, nextCursor: historyId });
  };
}

// The fixture corpus: one INBOUND stale thread (fires the insight + carries a
// question), one policy, one decision. Real Ollama extracts facts/entities from
// these DERIVED summaries.
const CORPUS_SPECS: MockRecordSpec[] = [
  {
    externalId: "thread-refund-q",
    derived:
      "A customer asked whether they can still get a refund on their annual plan and is waiting for a reply. No one has responded yet.",
    raw:
      "Hi team, I'm writing to ask whether I can still get a refund on my annual plan. I haven't heard back yet and would appreciate a reply. Thanks.",
    daysAgo: 3,
    direction: "INBOUND",
    messageCount: 1,
  },
  {
    externalId: "thread-refund-policy",
    derived:
      "The team confirmed the company refund policy: customers can receive a full refund within 30 days of purchase, no questions asked.",
    raw:
      "Confirming our refund policy for everyone: customers can receive a full refund within 30 days of purchase, no questions asked. Please apply this consistently.",
    daysAgo: 6,
    direction: "OUTBOUND",
    messageCount: 3,
  },
  {
    externalId: "thread-acme-renewal",
    derived:
      "Leadership decided to renew the Acme annual contract at the standard rate, effective next quarter.",
    raw:
      "Decision: we will renew the Acme annual contract at the standard rate, effective next quarter. Please prepare the paperwork.",
    daysAgo: 9,
    direction: "OUTBOUND",
    messageCount: 4,
  },
];

// ---------------------------------------------------------------------------
// Throwaway pgvector DB (the test-suite pattern, inlined so we do not import the
// vitest helpers, which bind their own DATABASE_URL at module top).
// ---------------------------------------------------------------------------
async function startDb(): Promise<{ container: string; stop: () => void }> {
  const container = `cobrain-mockloop-pg-${randomUUID().slice(0, 8)}`;
  sh(
    `docker run --rm -d --name ${container} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_mockloop ` +
      `-p ${PG_PORT}:5432 pgvector/pgvector:pg16`,
  );
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      sh(`docker exec ${container} pg_isready -U postgres`);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("Postgres not ready in 60s");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  sh(`DATABASE_URL='${DB_URL}' npx prisma migrate deploy --schema packages/database/prisma/schema.prisma`);
  sh(
    `DATABASE_URL='${DB_URL}' npx prisma db execute --file packages/database/prisma/manual-indexes.sql --schema packages/database/prisma/schema.prisma`,
  );
  return { container, stop: () => { try { sh(`docker stop ${container}`); } catch { /* ignore */ } } };
}

async function main(): Promise<void> {
  console.log("mock-loop-e2e: mock connector -> real Ollama brain -> insights\n");
  console.log(`  DB:    ${DB_URL}`);
  console.log(`  Ollama: ${process.env["OLLAMA_MODEL"]} + ${process.env["OLLAMA_EMBED_MODEL"]}`);
  console.log(`  billing: ${process.env["BILLING_ENABLED"] ?? "(unset -> kill-switch OFF)"}`);

  phase("0. Boot throwaway pgvector + migrate");
  const db = await startDb();
  const dbm = await import("@connectai/database");
  const prisma = dbm.createPrismaClient(DB_URL);

  try {
    const now = Date.now();

    phase("1. Connect a MOCK system (no OAuth)");
    const ws = await prisma.workspace.create({ data: { name: "Mock Loop WS" } });
    // budgets left null => no limit (packages/inference/src/budget.ts).
    const ct = await prisma.connectorType.create({
      data: {
        key: "gmail",
        mechanism: "API",
        capabilities: { read: ["email_thread"], act: ["send_email_reply"] },
        tosRisk: "LOW",
        displayName: "Gmail (mock)",
      },
    });
    const conn = await prisma.connection.create({
      data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });
    check("workspace + READY mock connection created", true, `ws=${ws.id} conn=${conn.id}`);

    const entitled = await loopEntitled(prisma, ws.id, "mock-loop", () => {});
    check("loop is gate-free with billing OFF (kill-switch)", entitled === true);

    phase("2. Ingest mock data through the REAL pipeline + REAL Ollama");
    const corpus = CORPUS_SPECS.map((s) => buildRecord(s, now));
    const effects: SyncConnectionEffects = {
      read: makeFixtureRead(corpus, "hist-1"),
      dispatch: liveDispatch, // REAL Ollama (qwen3.5)
      embed: liveEmbed, //       REAL Ollama (mxbai-embed-large) over derived
      // GOVERNED-RAW: wire the raw embedder so the rawChunks above are embedded over
      // RAW (embeddingSource='raw'), the substrate the S3 raw-only recall layer reads.
      embedRaw: liveEmbedRaw,
      sinks: buildBrainSinks({ prisma, workspaceId: ws.id, connectionId: conn.id }),
      repo: buildSyncStateRepo(prisma),
      onWarn: (m) => console.warn(`  WARN ${m}`),
    };
    console.log(`  ingesting ${corpus.length} mock records (real Ollama, may take ~30-90s cold)...`);
    const synced = await syncConnectionCore(
      { workspaceId: ws.id, connectionId: conn.id, phase: "COLD_START_RECENT" },
      effects,
    );
    check("syncConnectionCore ok", synced.ok, synced.ok ? "" : `${synced.error.code}: ${synced.error.message}`);
    if (synced.ok) {
      check("episodes written", synced.data.ingest.episodesWritten >= 1, `+${synced.data.ingest.episodesWritten}`);
    }

    phase("3. Assert Ollama actually derived the brain");
    const [episodes, facts, entities, summaries, embeddings, chunks] = await Promise.all([
      prisma.episode.count({ where: { workspaceId: ws.id } }),
      prisma.brainFact.count({ where: { workspaceId: ws.id } }),
      prisma.derivedEntity.count({ where: { workspaceId: ws.id } }),
      prisma.summary.count({ where: { workspaceId: ws.id } }),
      prisma.embedding.count({ where: { workspaceId: ws.id } }),
      prisma.chunk.count({ where: { workspaceId: ws.id } }),
    ]);
    console.log(
      `  counts: episodes=${episodes} chunks=${chunks} embeddings=${embeddings} ` +
        `facts=${facts} entities=${entities} summaries=${summaries}`,
    );
    check("episodes >= 3", episodes >= 3);
    check("Ollama extracted BrainFacts (>= 1 durable fact)", facts >= 1);
    check("Ollama resolved DerivedEntities (>= 1)", entities >= 1);
    check("summaries written (>= 1)", summaries >= 1);
    check("embeddings written and = chunk count", embeddings >= 1 && embeddings === chunks, `${embeddings}/${chunks}`);

    // GOVERNED-RAW (S3): the durable raw substrate is populated and embedded over RAW.
    const rawChunkCount = await prisma.chunk.count({ where: { workspaceId: ws.id, rawText: { not: null } } });
    const rawEmbeddings = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM "Embedding" WHERE "workspaceId" = ${ws.id} AND "embeddingSource" = 'raw'
    `;
    const rawEmbN = Number(rawEmbeddings[0]?.n ?? 0n);
    check("Chunk.rawText populated (governed-raw default)", rawChunkCount >= 3, `${rawChunkCount} raw chunks`);
    check("embeddings tagged embeddingSource='raw'", rawEmbN >= 3, `${rawEmbN} raw embeddings`);

    const sampleFacts = await prisma.brainFact.findMany({
      where: { workspaceId: ws.id },
      select: { statement: true, kind: true, confidence: true },
      take: 6,
    });
    console.log("  sample derived facts (Ollama):");
    for (const f of sampleFacts) console.log(`    - [${f.kind} ${f.confidence}] ${f.statement}`);

    // Privacy spot-check: the durable derived text must not echo any forbidden raw
    // shape. Our fixtures are derived-only, so this asserts the pipeline kept it that way.
    const allDerived = [
      ...sampleFacts.map((f) => f.statement),
      ...(await prisma.summary.findMany({ where: { workspaceId: ws.id }, select: { summaryText: true } })).map((s) => s.summaryText),
    ].join(" ");
    check("no email-address-shaped leak in derived text", !/[\w.+-]+@[\w.-]+\.\w+/.test(allDerived));

    phase("4. Insight pass (deterministic) over the ingested episodes");
    const pass1 = await runInsightPass({ workspaceId: ws.id, deps: { prisma } });
    const insights = await prisma.insight.findMany({
      where: { workspaceId: ws.id },
      select: { insightType: true, observation: true, confidence: true },
    });
    console.log(`  insight pass: created=${pass1.insightsCreated} skipped=${pass1.insightsSkippedDuplicate}`);
    for (const i of insights) console.log(`    - [${i.insightType} ${i.confidence}] ${i.observation}`);
    check("at least one insight fired", insights.length >= 1);
    check(
      "unanswered_email insight present (from the stale INBOUND thread)",
      insights.some((i) => i.insightType === "unanswered_email"),
    );

    const pass2 = await runInsightPass({ workspaceId: ws.id, deps: { prisma } });
    check("insight pass is idempotent (re-run creates 0)", pass2.insightsCreated === 0, `created=${pass2.insightsCreated}`);

    phase("5. RAW-ONLY recall (S3) over the ingested governed raw");
    // The S3 recall pipeline (raw-only hybrid + ACT-R + spreading activation) runs
    // over Chunk.rawText + embeddingSource='raw'. The query embedder defaults to the
    // real inference embed() chokepoint (Ollama here). A refund query must surface a
    // raw passage from the refund-policy thread.
    const dbm2 = await import("@connectai/database");
    const passages = await dbm2.runWithWorkspace(ws.id, () =>
      recall(ws.id, { query: "refund policy 30 days", topK: 5 }, prisma),
    );
    console.log(`  raw-only recall returned ${passages.length} passage(s)`);
    for (const p of passages.slice(0, 3)) console.log(`    - [${p.sourceType}] ${p.text.slice(0, 80)}...`);
    check("raw-only recall returns >= 1 passage", passages.length >= 1);
    check(
      "a returned passage is the RAW refund-policy body (grounded in Chunk.rawText)",
      passages.some((p) => /refund within 30 days|full refund within 30 days/i.test(p.text)),
    );

    phase("Result");
    if (failures === 0) {
      console.log("  ALL CHECKS PASSED: mock connect -> real Ollama brain -> insights, gate-free.\n");
    } else {
      console.log(`  ${failures} CHECK(S) FAILED.\n`);
    }
  } finally {
    await prisma.$disconnect();
    db.stop();
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error("mock-loop-e2e threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
