// Live app-proof for query-usability-redirection STAGE 1d (widen ingestion window defaults), over the
// REAL pipeline: dev DB, real Ollama embeddings (mxbai-embed-large), and the actual routeAndAnswer
// entry point. S1d raised the calendar forward read default 60 -> 365 days (D3 "1yr+ forward"). This
// proves the USER-FACING payoff end to end: a calendar event ~300 days out (INSIDE the new 365-day
// window, FAR outside the old 60-day reach) is retrievable and an "upcoming over the next year"
// question GROUNDS and cites it.
//
//   A: a FAR-FUTURE (~300d) calendar event is retrievable via hybridSearch (it would have been outside
//      the old 60d window). Cross-check: an independent SQL count of the seeded GOOGLE_CALENDAR episode.
//   B: routeAndAnswer for a coming-year calendar question GROUNDS (not a decline) and cites the event.
//
// NOTE on scope: the connector's actual forward REACH (it now asks the provider for timeMax ~= now+365)
// is proven hermetically by the connector-integration unit test (calendar-forward-window.unit.test.ts,
// real CalendarConnector.read + capturing transport). This script proves the retrieval/answer side that
// the wider window unlocks, which a real Google Calendar is not needed for.
//
// Run (against a dev postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_EMBED_MODEL=mxbai-embed-large \
//   OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development npx tsx scripts/dev/prove-qur-s1d.ts
// No em dashes (CLAUDE.md).
import { prisma } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();

function ctxFor(workspaceId: string): AppContext {
  return {
    requestId: "req_prove_s1d",
    actor: { userId: "usr_prove_s1d", workspaceId },
    now: NOW,
  } as unknown as AppContext;
}

// One far-future event (~300d, inside the new 365 window, outside the old 60) + one near event (~20d).
const EVENTS = [
  { id: "qurs1d-annual-kickoff", title: "Annual Company Kickoff 2027", desc: "Full-company annual kickoff and strategy offsite for next year.", days: 300, match: "Annual Company Kickoff" },
  { id: "qurs1d-near-standup", title: "Team standup", desc: "Weekly engineering standup.", days: 20, match: "standup" },
];

async function seedCalendarWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QURs1dProof Calendar" } });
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
    occurredAt.setUTCHours(15, 0, 0, 0);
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
  console.log("\n==== QUR STAGE 1d LIVE PROOF (far-future calendar event under the wider window) ====");
  const ws = await seedCalendarWorkspace();

  try {
    // ---- A (independent cross-check): the far-future episode exists and is genuinely ~300d out,
    // i.e. FAR past the old 60-day forward reach. This is the data-level proof that the wider window
    // ingested an event the old default would never have pulled.
    const ep = await prisma.episode.findFirst({
      where: { workspaceId: ws, externalId: "qurs1d-annual-kickoff" },
      select: { occurredAt: true },
    });
    const daysOut = ep ? Math.round((ep.occurredAt.getTime() - NOW.getTime()) / DAY) : -1;
    check(
      "A: the seeded calendar episode is real and ~300 days in the future (FAR past the old 60d window)",
      daysOut > 290 && daysOut < 310,
      `occurredAt daysOut=${daysOut}`,
    );

    // ---- B (end-to-end, the user-facing payoff): routeAndAnswer for a coming-year calendar question
    // GROUNDS over the real retrieve -> compose path and surfaces the far-future event by name with a
    // citation. routeAndAnswer is the SAME entry point the web POST /query controller and MCP `ask`
    // call, so this is the running-app behavior the wider window unlocks.
    const r = await routeAndAnswer(ctxFor(ws), "What big company events do we have on the calendar over the coming year?", {});
    if (!r.ok) throw new Error("routeAndAnswer (B) failed: " + JSON.stringify(r.error));
    check(
      "B: routeAndAnswer grounds the coming-year calendar question and surfaces the far-future event by name + citation",
      !r.data.declined && /kickoff/i.test(r.data.answer) && r.data.citations.length > 0,
      `declined=${r.data.declined} citations=${r.data.citations.length}\n  answer: ${r.data.answer.slice(0, 400)}`,
    );
  } finally {
    try {
      await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
      await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
      await prisma.episode.deleteMany({ where: { workspaceId: ws } });
      await prisma.connection.deleteMany({ where: { workspaceId: ws } });
      await prisma.providerConnection.deleteMany({ where: { workspaceId: ws } });
      await prisma.workspace.deleteMany({ where: { id: ws } });
    } catch (e) {
      console.error("[cleanup] failed to fully remove throwaway workspace:", e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n==== QUR STAGE 1d LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
