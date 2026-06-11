// Live app-proof for query-usability-redirection STAGE 0, over the REAL pipeline: the dev DB, real
// Ollama embeddings (mxbai-embed-large) for retrieval, and the actual routeAndAnswer entry point
// that BOTH the web POST /query controller and the MCP `ask` tool call. Proves the two Stage 0
// backend fixes are observable in the running path (not just unit tests):
//
//   A (double provider-filter delete): a CALENDAR-scoped hybridSearch returns ROWS. Before the fix
//      the normalized (GOOGLE_CALENDAR) and raw (CALENDAR) provider predicates AND'd to the empty
//      set and returned ZERO rows for every source-scoped query (the screenshot's meetings decline).
//      Cross-check: an independent SQL count of GOOGLE_CALENDAR episodes for the workspace.
//   A2 (e2e): routeAndAnswer for an upcoming-meetings question GROUNDS (not a decline).
//   B (named-but-unconnected provider): on a workspace with ONLY calendar connected, a question that
//      names Slack returns reason="capability-gap" (the deterministic namedProviderGapKind) and an
//      honest connect prompt, NEVER the generic "could not find an answer in your connected data".
//
// Run (against a dev postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_EMBED_MODEL=mxbai-embed-large \
//   OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development npx tsx scripts/dev/prove-qur-s0.ts
// No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../apps/api/src/application/services/query/router.js";
import { hybridSearch } from "../../apps/api/src/application/services/retrieval/hybrid-search.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();

// A deliberate partial AppContext stub for this throwaway proof: routeAndAnswer reads only
// requestId, actor (workspaceId), and now. The double cast documents that the rest is intentionally
// omitted (matches the prove-*.ts idiom); if AppContext grows a required field routeAndAnswer reads,
// update this stub.
function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: "req_prove_s0",
    actor: { userId: "usr_prove_s0", workspaceId },
    now: NOW,
  } as unknown as AppContext;
}

const EVENTS = [
  { id: "qurs0-product-review", title: "Product Review: Q3 roadmap", desc: "Review the Q3 product roadmap and open launch decisions.", days: 2, hour: 17, match: "Product Review" },
  { id: "qurs0-quarterly-planning", title: "Quarterly Planning offsite", desc: "Day-long planning offsite for next quarter's objectives.", days: 5, hour: 14, match: "Quarterly Planning" },
  { id: "qurs0-erin-1on1", title: "1:1 with Erin", desc: "Weekly check-in with Erin on engineering priorities.", days: 9, hour: 15, match: "Erin" },
];

async function seedCalendarWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QURs0Proof Calendar" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "google_calendar" } })) ??
    (await prisma.connectorType.create({
      data: { key: "google_calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" },
    }));
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  await prisma.providerConnection.create({
    data: { workspaceId: ws.id, provider: "GOOGLE_CALENDAR", status: "READY" },
  });

  for (const e of EVENTS) {
    const occurredAt = new Date(NOW.getTime() + e.days * DAY);
    occurredAt.setUTCHours(e.hour, 0, 0, 0);
    const episode = await prisma.episode.create({
      data: {
        workspaceId: ws.id,
        connectionId: conn.id,
        provider: "GOOGLE_CALENDAR",
        externalId: e.id,
        kind: "CALENDAR_EVENT",
        occurredAt,
        breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: e.id, permalink: `https://calendar.google.com/event?eid=${e.id}` },
        coverageState: "RECENT_WINDOW",
      },
    });
    const rawText = `${e.title}\n\n${e.desc}`;
    const chunk = await prisma.chunk.create({
      data: {
        workspaceId: ws.id,
        episodeId: episode.id,
        rawText,
        derivedText: rawText,
        breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: e.id, permalink: `https://calendar.google.com/event?eid=${e.id}` },
        tokenCount: rawText.split(/\s+/).length,
      },
    });
    const embedded = await embed({ workspaceId: ws.id, texts: [rawText], model: "OLLAMA_EMBED" });
    if (!embedded.ok) throw new Error(`embed failed: ${JSON.stringify(embedded.error)}`);
    const literal = `[${embedded.data.vectors[0]!.join(",")}]`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`,
      `emb_${chunk.id}`,
      ws.id,
      chunk.id,
      literal,
      embedded.data.model,
    );
  }
  return ws.id;
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail.replace(/\n/g, "\n  ")}`);
  ok ? pass++ : fail++;
}

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log("\n==== QUR STAGE 0 LIVE PROOF ====");
  const calWs = await seedCalendarWorkspace();

  try {
    // ---- A: double provider-filter fix. CALENDAR-scoped hybridSearch returns rows.
    const passages = await runWithWorkspace(calWs, () =>
      hybridSearch(calWs, { query: "what meetings are coming up", topK: 10, sourceTypes: ["CALENDAR"] }, prisma),
    );
    const providers = [...new Set(passages.map((p) => p.sourceType))];
    check(
      "A: CALENDAR-scoped hybridSearch returns ROWS (double-filter fix; pre-fix this was zero)",
      passages.length > 0,
      `rows=${passages.length} providers=${JSON.stringify(providers)}`,
    );

    // Independent cross-check: the rows are real (an out-of-band SQL count of the seeded provider).
    const episodeCount = await prisma.episode.count({ where: { workspaceId: calWs, provider: "GOOGLE_CALENDAR" } });
    check(
      "A cross-check: GOOGLE_CALENDAR episodes actually exist for the workspace",
      episodeCount === EVENTS.length && passages.length > 0,
      `episodeCount=${episodeCount} (expected ${EVENTS.length}), retrieved=${passages.length}`,
    );

    // ---- A2: e2e the same question through the real routeAndAnswer grounds (not a decline).
    const r1 = await routeAndAnswer(ctxFor(calWs), "What meetings do I have coming up over the next two weeks?", {});
    if (!r1.ok) throw new Error("routeAndAnswer (A2) failed: " + JSON.stringify(r1.error));
    check(
      "A2: routeAndAnswer grounds the upcoming-meetings question (not a decline)",
      !r1.data.declined,
      `declined=${r1.data.declined}\n  answer: ${r1.data.answer.slice(0, 300)}`,
    );

    // ---- B: a question naming an UNCONNECTED provider (Slack) returns capability-gap, not the
    // generic no-grounding string. Deterministic (namedProviderGapKind), no Ollama dependence.
    const r2 = await routeAndAnswer(ctxFor(calWs), "What recent customer or product decisions came up in Slack?", {});
    if (!r2.ok) throw new Error("routeAndAnswer (B) failed: " + JSON.stringify(r2.error));
    const a2 = r2.data.answer;
    const reason = (r2.data as { reason?: string }).reason;
    check(
      "B: Slack question on a Slack-less workspace returns reason=capability-gap (named-provider detection)",
      r2.data.declined === true && reason === "capability-gap",
      `declined=${r2.data.declined} reason=${reason}\n  answer: ${a2}`,
    );
    check(
      "B: the capability-gap answer is honest (mentions connect/connections), NOT the generic 'could not find an answer' string",
      a2.includes("/connections") && !/could not find an answer to that in your connected data/i.test(a2),
      `answer: ${a2}`,
    );
  } finally {
    try {
      await prisma.embedding.deleteMany({ where: { workspaceId: calWs } });
      await prisma.chunk.deleteMany({ where: { workspaceId: calWs } });
      await prisma.episode.deleteMany({ where: { workspaceId: calWs } });
      await prisma.connection.deleteMany({ where: { workspaceId: calWs } });
      await prisma.providerConnection.deleteMany({ where: { workspaceId: calWs } });
      await prisma.workspace.deleteMany({ where: { id: calWs } });
    } catch (e) {
      console.error("[cleanup] failed to fully remove throwaway workspace:", e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n==== QUR STAGE 0 LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
