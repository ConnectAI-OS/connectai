// mock-provider-e2e: the FAITHFUL upgrade over scripts/dev/mock-loop-e2e.ts.
//
// Instead of injecting a pre-derived fixture connector read (which skips the HTTP
// transport + the synthesize-and-discard boundary), this runs the REAL Gmail connector
// against a MOCK provider HTTP server (the Stripe-mock pattern for data sources). Raw
// Gmail payloads (subjects, bodies, display names, addresses) flow through the genuine
// transport -> synthesize-and-discard -> REAL local Ollama derivation -> ingest, then the
// deterministic insight pass fires. It proves, at the DB layer, that:
//   - Ollama actually derived the brain (facts, entities, summaries, 1024-dim embeddings),
//   - an unanswered_email insight fired from a stale INBOUND thread,
//   - and (the whole point) NO raw subject / body / display name / address survives into
//     any durable derived column. That is the synthesize-and-discard privacy posture
//     (.claude/rules/database.md) tested end to end with real raw input.
//
// TOKEN STRATEGY B (self-contained, no Infisical/vault): the REAL GmailConnector is built
// with a MOCK repository returning a canned access token + the account mailbox address
// (the gmail-connector.test.ts pattern), while the REAL transports hit the mock server via
// GMAIL_API_URL. So: real connector + real transports + real Ollama synthesizer, only the
// token source is mocked.
//
// Prereqs: docker + a local Ollama at :11434 with qwen3.5:latest and mxbai-embed-large.
// Usage: npx tsx scripts/dev/mock-provider-e2e.ts
//
// No em dashes (CLAUDE.md).

// --- env MUST be set before importing @connectai/database (the prisma singleton + the F3
// budget check read process.env at import / first use). Also before the connectors import,
// so GMAIL_API_URL is read when the transport builds. --------------------------------------
const PG_PORT = 55778;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/cobrain_mockprov?schema=public`;
process.env["DATABASE_URL"] = DB_URL;
process.env["NODE_ENV"] = process.env["NODE_ENV"] ?? "development";
process.env["COBRAIN_INFERENCE_PROVIDER"] = process.env["COBRAIN_INFERENCE_PROVIDER"] ?? "ollama";
process.env["OLLAMA_MODEL"] = process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest";
process.env["OLLAMA_EMBED_MODEL"] = process.env["OLLAMA_EMBED_MODEL"] ?? "mxbai-embed-large";
// Leave BILLING_ENABLED unset on purpose (kill-switch OFF).

import { execSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ok, type AppResult } from "@connectai/result";

import { GmailConnector } from "@connectai/connections";
import type { GmailSearchTransport } from "../../packages/connections/src/gmail/search.js";
import type { GmailThreadTransport } from "../../packages/connections/src/gmail/thread.js";

import {
  syncConnectionCore,
  type SyncConnectionEffects,
} from "../../apps/loop-svc/src/sync/sync-connection.js";
import { liveDispatch, liveEmbed, buildSyncStateRepo } from "../../apps/loop-svc/src/sync/live.js";
import { buildBrainSinks } from "../../apps/api/src/application/services/ingest/brain-sinks.js";
import { makeOllamaGmailSynthesize } from "../../apps/api/src/application/services/ingest/gmail-synthesize.js";
import { runInsightPass } from "../../apps/api/src/application/insights/run-insight-pass.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// The Gmail fixtures (CommonJS) carry the KNOWN_FORBIDDEN raw strings + the account email.
const gmailFixtures = require(join(__dirname, "..", "test", "mock-fixtures", "gmail.js")) as {
  ACCOUNT_EMAIL: string;
  KNOWN_FORBIDDEN: string[];
};

// ---------------------------------------------------------------------------
// Tiny test-report helpers (lifted from mock-loop-e2e.ts).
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
// Mock provider HTTP server: spawn it, capture the OS-assigned port from stdout (the
// stripe-mock handshake), then point GMAIL_API_URL at it.
// ---------------------------------------------------------------------------
async function startMockServer(): Promise<{ baseUrl: string; stop: () => void }> {
  const scriptPath = join(__dirname, "..", "test", "provider-mock-server.js");
  const child: ChildProcess = spawn("node", [scriptPath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });
  child.stderr?.on("data", (d) => process.stderr.write(`  [mock] ${String(d).trim()}\n`));

  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("mock server did not print a port in 10s")), 10_000);
    child.stdout?.on("data", (d) => {
      buf += String(d);
      const line = buf.split("\n")[0]?.trim();
      const parsed = line ? parseInt(line, 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        clearTimeout(timer);
        resolve(parsed);
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`mock server exited early (${code})`)));
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Strategy B: a MOCK repository (canned token + account mailbox address) wired into the
// REAL GmailConnector. Only the token source is mocked; the transports are real and hit
// GMAIL_API_URL (the mock server).
// ---------------------------------------------------------------------------
function mockRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(gmailFixtures.ACCOUNT_EMAIL),
  };
}

// Build the REAL Gmail search + thread transports over GMAIL_API_URL. This mirrors
// server-connectors.ts buildGmailTransports() exactly (that fn is not exported, so it is
// inlined here); the only difference is the token comes from the mock repository, not the
// vault. The transports are the genuine fetch-backed { ok, status, data } ports the lifted
// gmail/search.ts + gmail/thread.ts mechanics consume.
function buildRealGmailTransports(): {
  searchTransport: GmailSearchTransport;
  threadTransport: GmailThreadTransport;
} {
  const apiBase = process.env["GMAIL_API_URL"] ?? "https://gmail.googleapis.com/gmail/v1";
  const fetcher = fetch;

  const fetchThread = async (input: { accessToken: string; threadId: string }) => {
    const response = await fetcher(
      `${apiBase}/users/me/threads/${encodeURIComponent(input.threadId)}?format=full`,
      { headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" } },
    );
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  };

  const searchTransport: GmailSearchTransport = {
    async searchThreads(input) {
      const url = new URL(`${apiBase}/users/me/threads`);
      url.searchParams.set("q", input.query);
      const response = await fetcher(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    fetchThread,
    async listHistory(input) {
      const url = new URL(`${apiBase}/users/me/history`);
      url.searchParams.set("startHistoryId", input.startHistoryId);
      if (input.pageToken) url.searchParams.set("pageToken", input.pageToken);
      const response = await fetcher(url.toString(), {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
    async getProfileHistoryId(input) {
      const response = await fetcher(`${apiBase}/users/me/profile`, {
        headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/json" },
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data };
    },
  };

  const threadTransport: GmailThreadTransport = {
    fetchThread,
    async markThreadRead() {
      return { ok: true, status: 200, data: null };
    },
  };

  return { searchTransport, threadTransport };
}

// ---------------------------------------------------------------------------
// Throwaway pgvector DB (inlined, like mock-loop-e2e.ts, so we never touch the dev DB).
// ---------------------------------------------------------------------------
async function startDb(): Promise<{ container: string; stop: () => void }> {
  const container = `cobrain-mockprov-pg-${randomUUID().slice(0, 8)}`;
  sh(
    `docker run --rm -d --name ${container} ` +
      `-e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=cobrain_mockprov ` +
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
  return {
    container,
    stop: () => {
      try {
        sh(`docker stop ${container}`);
      } catch {
        /* ignore */
      }
    },
  };
}

async function main(): Promise<void> {
  console.log("mock-provider-e2e: REAL Gmail connector -> MOCK provider server -> real Ollama -> insights\n");
  console.log(`  DB:     ${DB_URL}`);
  console.log(`  Ollama: ${process.env["OLLAMA_MODEL"]} + ${process.env["OLLAMA_EMBED_MODEL"]}`);

  phase("0. Boot mock provider server + throwaway pgvector + migrate");
  const mock = await startMockServer();
  // Point the connector base-URL overrides at the mock (zero connector code changes).
  process.env["GMAIL_API_URL"] = `${mock.baseUrl}/gmail/v1`;
  process.env["GOOGLE_CALENDAR_API_URL"] = `${mock.baseUrl}/calendar/v3`;
  process.env["GRANOLA_API_URL"] = `${mock.baseUrl}/granola/v1`;
  process.env["GOOGLE_OAUTH_TOKEN_URL"] = `${mock.baseUrl}/oauth2/token`;
  console.log(`  mock server: ${mock.baseUrl} (GMAIL_API_URL=${process.env["GMAIL_API_URL"]})`);

  const db = await startDb();
  const dbm = await import("@connectai/database");
  const prisma = dbm.createPrismaClient(DB_URL);

  try {
    phase("1. Seed Workspace + ConnectorType + Connection + ProviderConnection/Account (READY)");
    const ws = await prisma.workspace.create({ data: { name: "Mock Provider WS" } });
    // budgets left null => no limit (packages/inference/src/budget.ts).
    const ct = await prisma.connectorType.create({
      data: {
        key: "gmail",
        mechanism: "API",
        capabilities: { read: ["email_thread"], act: ["send_email_reply"] },
        tosRisk: "LOW",
        displayName: "Gmail (mock provider)",
      },
    });
    const conn = await prisma.connection.create({
      data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
    });
    // The OAuth-side pair. buildLiveSyncEffects is NOT used here (Strategy B builds the
    // connector directly), but seeding a READY ProviderConnection + ProviderAccount keeps
    // the seed faithful to production and lets a Strategy-A variant reuse the same rows.
    const pc = await prisma.providerConnection.create({
      data: { workspaceId: ws.id, provider: "GMAIL", status: "READY", accountLabel: "Gmail (mock)" },
    });
    const pa = await prisma.providerAccount.create({
      data: {
        workspaceId: ws.id,
        connectionId: pc.id,
        provider: "GMAIL",
        kind: "GMAIL_MAILBOX",
        status: "READY",
        externalAccountId: gmailFixtures.ACCOUNT_EMAIL,
        displayName: `Gmail - ${gmailFixtures.ACCOUNT_EMAIL}`,
      },
    });
    check("seeded ws + READY connection + provider account", true, `ws=${ws.id} conn=${conn.id} pa=${pa.id}`);

    phase("2. Build the REAL Gmail connector (Strategy B) + ingest via the REAL pipeline + REAL Ollama");
    const { searchTransport, threadTransport } = buildRealGmailTransports();
    const synthesize = makeOllamaGmailSynthesize({
      workspaceId: ws.id,
      dispatch: liveDispatch,
      onWarn: (m) => console.warn(`  WARN synth ${m}`),
    });
    const gmailConnector = new GmailConnector({
      repository: mockRepository(),
      searchTransport,
      threadTransport,
      synthesize,
    });

    const providerAccountId = pa.id;
    const effects: SyncConnectionEffects = {
      // The REAL connector read (window -> connector.read). Raw payloads flow through the
      // genuine HTTP transport + synthesize-and-discard inside read(); only derived text
      // reaches the LakeRecord.
      read: (window) =>
        gmailConnector.read({
          kind: "email.thread",
          workspaceId: ws.id,
          providerAccountId,
          window,
        }),
      dispatch: liveDispatch,
      embed: liveEmbed,
      sinks: buildBrainSinks({ prisma, workspaceId: ws.id, connectionId: conn.id }),
      repo: buildSyncStateRepo(prisma),
      onWarn: (m) => console.warn(`  WARN ${m}`),
    };

    console.log("  ingesting mock threads through the REAL transport + real Ollama (may take ~30-90s cold)...");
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
    check("episodes >= 3", episodes >= 3, `${episodes}`);
    check("Ollama extracted BrainFacts (>= 1)", facts >= 1, `${facts}`);
    check("Ollama resolved DerivedEntities (>= 1)", entities >= 1, `${entities}`);
    check("summaries written (>= 1)", summaries >= 1, `${summaries}`);
    check("embeddings written and = chunk count", embeddings >= 1 && embeddings === chunks, `${embeddings}/${chunks}`);

    const sampleFacts = await prisma.brainFact.findMany({
      where: { workspaceId: ws.id },
      select: { statement: true, kind: true, confidence: true },
      take: 8,
    });
    console.log("  sample derived facts (Ollama):");
    for (const f of sampleFacts) console.log(`    - [${f.kind} ${f.confidence}] ${f.statement}`);

    phase("4. PRIVACY: no raw provider string survives into any durable derived column");
    // Gather EVERY durable text-bearing column for the workspace.
    const [allFacts, allChunks, allSummaries, allEntities, allEpisodes] = await Promise.all([
      prisma.brainFact.findMany({ where: { workspaceId: ws.id }, select: { statement: true } }),
      prisma.chunk.findMany({ where: { workspaceId: ws.id }, select: { derivedText: true } }),
      prisma.summary.findMany({ where: { workspaceId: ws.id }, select: { summaryText: true } }),
      prisma.derivedEntity.findMany({ where: { workspaceId: ws.id }, select: { entityKey: true, attributes: true } }),
      prisma.episode.findMany({
        where: { workspaceId: ws.id },
        select: { breadcrumb: true, participantsHash: true, externalId: true, provider: true },
      }),
    ]);

    // The durable corpus: every derived statement / chunk / summary, plus entity keys +
    // attributes (JSON) and episode breadcrumb + participantsHash + externalId (JSON / text).
    const durableCorpus = [
      ...allFacts.map((f) => f.statement),
      ...allChunks.map((c) => c.derivedText),
      ...allSummaries.map((s) => s.summaryText),
      ...allEntities.map((e) => `${e.entityKey} ${JSON.stringify(e.attributes)}`),
      ...allEpisodes.map(
        (e) => `${e.externalId} ${e.provider} ${JSON.stringify(e.breadcrumb)} ${JSON.stringify(e.participantsHash)}`,
      ),
    ].join("\n");

    const forbidden: string[] = gmailFixtures.KNOWN_FORBIDDEN;
    // The reusable scan: returns the forbidden strings present in a given corpus.
    const scanForLeaks = (corpus: string): string[] => forbidden.filter((s) => corpus.includes(s));

    const leaked = scanForLeaks(durableCorpus);
    check(
      "NO known forbidden raw string in any durable derived column",
      leaked.length === 0,
      leaked.length === 0 ? `scanned ${forbidden.length} strings, 0 leaks` : `LEAKED: ${leaked.join(" | ")}`,
    );

    // NEGATIVE CHECK (adversarial, plant-a-leak): prove the scan actually BITES. We
    // deliberately write a forbidden raw string into a durable Chunk, re-run the SAME scan
    // over the (now-polluted) durable corpus, and assert it CATCHES the leak. Then we
    // delete the planted row so the DB is clean. This proves a real leak would fail the
    // check above (a clean pass over an empty / no-op corpus cannot masquerade as a pass).
    const planted = forbidden[0]!; // a known forbidden subject/name/address/body string
    const anyEpisodeId = allEpisodes.length > 0
      ? (await prisma.episode.findFirst({ where: { workspaceId: ws.id }, select: { id: true } }))?.id
      : undefined;
    let plantBites = false;
    if (anyEpisodeId) {
      const plantedChunk = await dbm
        .runWithWorkspace(ws.id, () =>
          prisma.chunk.create({
            data: {
              workspaceId: ws.id,
              episodeId: anyEpisodeId,
              derivedText: `LEAK-PROBE (deleted immediately): ${planted}`,
              breadcrumb: { provider: "GMAIL", externalId: "leak-probe" },
              tokenCount: 1,
            },
            select: { id: true },
          }),
        );
      const pollutedCorpus = await prisma.chunk.findMany({
        where: { workspaceId: ws.id },
        select: { derivedText: true },
      });
      plantBites = scanForLeaks(pollutedCorpus.map((c) => c.derivedText).join("\n")).includes(planted);
      // Roll back the plant so the durable store is left clean.
      await dbm.runWithWorkspace(ws.id, () =>
        prisma.chunk.deleteMany({ where: { id: plantedChunk.id, workspaceId: ws.id } }),
      );
    }
    check(
      "negative check: a deliberately-planted leak IS caught by the scan (then removed)",
      plantBites,
      plantBites ? `planted "${planted.slice(0, 32)}..." and the scan flagged it` : "plant was NOT caught",
    );

    phase("5. Insight pass (deterministic) over the ingested episodes");
    const pass1 = await runInsightPass({ workspaceId: ws.id, deps: { prisma } });
    const insights = await prisma.insight.findMany({
      where: { workspaceId: ws.id },
      select: { insightType: true, observation: true, confidence: true },
    });
    console.log(`  insight pass: created=${pass1.insightsCreated} skipped=${pass1.insightsSkippedDuplicate}`);
    for (const i of insights) console.log(`    - [${i.insightType} ${i.confidence}] ${i.observation}`);
    check("at least one insight fired", insights.length >= 1, `${insights.length}`);
    check(
      "unanswered_email insight present (from the stale INBOUND thread)",
      insights.some((i) => i.insightType === "unanswered_email"),
    );

    const pass2 = await runInsightPass({ workspaceId: ws.id, deps: { prisma } });
    check("insight pass is idempotent (re-run creates 0)", pass2.insightsCreated === 0, `created=${pass2.insightsCreated}`);

    phase("Result");
    if (failures === 0) {
      console.log("  ALL CHECKS PASSED: real Gmail connector -> mock provider -> real Ollama brain -> insights, privacy held.\n");
    } else {
      console.log(`  ${failures} CHECK(S) FAILED.\n`);
    }
  } finally {
    await prisma.$disconnect();
    db.stop();
    mock.stop();
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error("mock-provider-e2e threw:", e instanceof Error ? (e.stack ?? e.message) : e);
  process.exit(1);
});
