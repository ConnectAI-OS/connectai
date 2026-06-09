// End-to-end proof of the cohesive-query-planner (S1-S4) over the REAL pipeline: the dev DB, real
// Ollama embeddings (mxbai-embed-large) for retrieval, real Ollama compose (qwen3.5), and the actual
// routeAndAnswer entry point that BOTH the web POST /query controller and the MCP `ask` tool call.
//
// It seeds a workspace with a connected calendar + FUTURE calendar events (titles+descriptions held
// as durable rawText, embedded through the real chokepoint), and a second workspace with NOTHING
// connected, then drives routeAndAnswer for four claims and prints PASS/FAIL + the real answers:
//   S4 + S1: "what meetings do I have coming up over the next two weeks" -> a titles+times listing.
//   S2:      "what is my schedule like today" on an empty workspace -> a capability-gap + /connections.
//   S2:      "what is connected" -> lists Google Calendar.
//   S3 (structural): the cryptic "I could not turn that into a supported query." never appears.
//
// Run (against the dev:stack postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_BASE_URL=http://localhost:11434 \
//   NODE_ENV=development npx tsx scripts/dev/prove-cohesive-query.ts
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
    requestId: "req_prove",
    actor: { userId: "usr_prove", workspaceId },
    now: NOW,
  } as unknown as AppContext;
}

// `match` is a DISTINCTIVE substring used to detect the title in the answer (never a generic token
// like "1" from "1:1"). Three events fall INSIDE the next-two-weeks window; one is far outside it,
// to prove the dateFrom/dateTo window actually EXCLUDES out-of-window events from the listing.
const IN_WINDOW = [
  { id: "prove-product-review", title: "Product Review: Q3 roadmap", desc: "Review the Q3 product roadmap and open launch decisions.", days: 2, hour: 17, match: "Product Review" },
  { id: "prove-quarterly-planning", title: "Quarterly Planning offsite", desc: "Day-long planning offsite for next quarter's objectives.", days: 5, hour: 14, match: "Quarterly Planning" },
  { id: "prove-erin-1on1", title: "1:1 with Erin", desc: "Weekly check-in with Erin on engineering priorities.", days: 9, hour: 15, match: "Erin" },
];
const OUT_OF_WINDOW = { id: "prove-faraway-summit", title: "Faraway Leadership Summit", desc: "An offsite leadership summit well beyond the next two weeks.", days: 40, hour: 12, match: "Faraway Leadership Summit" };
const ALL_EVENTS = [...IN_WINDOW, OUT_OF_WINDOW];

async function seedCalendarWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "CohesiveQueryProof Calendar" } });
  // Reuse the seeded google_calendar ConnectorType if present, else create it.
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

  for (const e of ALL_EVENTS) {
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
  // S1b: --loop runs the SAME proof through the bounded agent loop (opts.loopMode) instead of the
  // oneshot pipeline, proving the loop reproduces the oneshot answers in the running app.
  const loopMode = process.argv.includes("--loop") ? ("loop" as const) : ("oneshot" as const);
  const ROUTE_OPTS = loopMode === "loop" ? { loopMode } : {};
  console.log(`\n==== COHESIVE QUERY PROOF (mode=${loopMode}) ====`);
  const calWs = await seedCalendarWorkspace();
  const emptyWs = (await prisma.workspace.create({ data: { name: "CohesiveQueryProof Empty" } })).id;

  try {
    // S4 + S1: the calendar listing repro -> titles + times.
    const q1 = "What meetings or events do I have coming up on my calendar over the next two weeks?";
    const r1 = await routeAndAnswer(ctxFor(calWs), q1, ROUTE_OPTS);
    if (!r1.ok) throw new Error("routeAndAnswer failed");
    const a1 = r1.data.answer;
    const titlesHit = IN_WINDOW.filter((e) => a1.includes(e.match)).length;
    check(
      "S4: calendar listing returns the upcoming events (titles). NOTE: semantic_search is relevance-ranked, not an exhaustive time-ordered lister, so a subset of in-window events is acceptable; a fully exhaustive listing is a documented follow-up.",
      !r1.data.declined && titlesHit >= 2,
      `declined=${r1.data.declined} | in-window titlesHit=${titlesHit}/3\n  answer: ${a1}`,
    );
    check(
      "S4: the dateFrom/dateTo window EXCLUDES the far-future (40-day) event",
      !a1.includes(OUT_OF_WINDOW.match),
      `out-of-window event present=${a1.includes(OUT_OF_WINDOW.match)}`,
    );
    check(
      "S3: the cryptic 'could not turn that into a supported query' is gone",
      !a1.includes("could not turn that into a supported query"),
      `answer-has-cryptic=${a1.includes("could not turn that into a supported query")}`,
    );

    // S2: empty workspace -> capability gap with the setup link.
    const r2 = await routeAndAnswer(ctxFor(emptyWs), "What is my schedule like today?", ROUTE_OPTS);
    if (!r2.ok) throw new Error("routeAndAnswer failed");
    const a2 = r2.data.answer;
    check(
      "S2: no-calendar schedule question -> capability gap + /connections link",
      r2.data.declined && (r2.data as { reason?: string }).reason === "capability-gap" && a2.includes("/connections"),
      `declined=${r2.data.declined} reason=${(r2.data as { reason?: string }).reason}\n  answer: ${a2}`,
    );

    // S2: what's connected -> lists Google Calendar.
    const r3 = await routeAndAnswer(ctxFor(calWs), "What is connected to this workspace?", ROUTE_OPTS);
    if (!r3.ok) throw new Error("routeAndAnswer failed");
    const a3 = r3.data.answer;
    check(
      "S2: 'what is connected' lists Google Calendar",
      !r3.data.declined && a3.includes("Google Calendar"),
      `answer: ${a3}`,
    );
  } finally {
    // Cleanup the throwaway workspaces. The Connection/Episode/Chunk/Embedding FKs are ON DELETE
    // RESTRICT (only ProviderConnection cascades), so children must be deleted FIRST, deepest-out.
    // Surface any failure rather than swallowing it (a silent failure would leak governed-raw rows).
    const ids = [calWs, emptyWs];
    try {
      await prisma.embedding.deleteMany({ where: { workspaceId: { in: ids } } });
      await prisma.chunk.deleteMany({ where: { workspaceId: { in: ids } } });
      await prisma.episode.deleteMany({ where: { workspaceId: { in: ids } } });
      await prisma.connection.deleteMany({ where: { workspaceId: { in: ids } } });
      await prisma.providerConnection.deleteMany({ where: { workspaceId: { in: ids } } });
      await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
    } catch (e) {
      console.error("[cleanup] failed to fully remove throwaway workspaces:", e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n==== COHESIVE QUERY PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
