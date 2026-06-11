// Live proof for Stage 0.5 (observability + tunability) over the REAL retrieval pipeline (dev DB +
// real Ollama embeddings). Proves:
//   narrowingTrace distinguishes "wrongly filtered" from "no data":
//     A) a matching query -> denseCandidates > 0 AND final > 0 (data found, nothing wrongly cut).
//     B) the SAME query with a deliberately impossible floor (config override) -> denseCandidates > 0
//        but final === 0: data existed, the dense floor cut it (the previously-invisible cause).
//     C) a source-filtered query over a provider with NO data -> denseCandidates === 0 with
//        hadSourceOrDateFilter === true: not the floor, the filter / absence of data.
//   The retrieval knobs are live config (B uses __setRetrievalConfigForTests to tighten the floor,
//   proving the knob changes behavior without a code edit).
//
// Run (against a dev postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_EMBED_MODEL=mxbai-embed-large \
//   OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development npx tsx scripts/dev/prove-qur-s0_5.ts
// No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace } from "@connectai/database";
import { embed } from "@connectai/inference";
import { recall } from "../../apps/api/src/application/services/retrieval/recall.js";
import {
  __setRetrievalConfigForTests,
  type NarrowingTrace,
} from "../../apps/api/src/application/services/retrieval/hybrid-search.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();

const EVENTS = [
  { id: "qurs05-product-review", title: "Product Review: Q3 roadmap", desc: "Review the Q3 product roadmap and launch decisions.", days: 2 },
  { id: "qurs05-quarterly-planning", title: "Quarterly Planning offsite", desc: "Day-long planning offsite for next quarter.", days: 5 },
  { id: "qurs05-erin-1on1", title: "1:1 with Erin", desc: "Weekly check-in with Erin on engineering priorities.", days: 9 },
];

async function seedCalendarWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QURs0.5Proof Calendar" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "google_calendar" } })) ??
    (await prisma.connectorType.create({
      data: { key: "google_calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" },
    }));
  const conn = await prisma.connection.create({
    data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} },
  });
  await prisma.providerConnection.create({ data: { workspaceId: ws.id, provider: "GOOGLE_CALENDAR", status: "READY" } });
  for (const e of EVENTS) {
    const occurredAt = new Date(NOW.getTime() + e.days * DAY);
    const episode = await prisma.episode.create({
      data: {
        workspaceId: ws.id, connectionId: conn.id, provider: "GOOGLE_CALENDAR", externalId: e.id,
        kind: "CALENDAR_EVENT", occurredAt,
        breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: e.id, permalink: `https://calendar.google.com/event?eid=${e.id}` },
        coverageState: "RECENT_WINDOW",
      },
    });
    const rawText = `${e.title}\n\n${e.desc}`;
    const chunk = await prisma.chunk.create({
      data: {
        workspaceId: ws.id, episodeId: episode.id, rawText, derivedText: rawText,
        breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: e.id, permalink: `https://calendar.google.com/event?eid=${e.id}` },
        tokenCount: rawText.split(/\s+/).length,
      },
    });
    const embedded = await embed({ workspaceId: ws.id, texts: [rawText], model: "OLLAMA_EMBED" });
    if (!embedded.ok) throw new Error(`embed failed: ${JSON.stringify(embedded.error)}`);
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`,
      `emb_${chunk.id}`, ws.id, chunk.id, `[${embedded.data.vectors[0]!.join(",")}]`, embedded.data.model,
    );
  }
  return ws.id;
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail}`);
  ok ? pass++ : fail++;
}

const PROBE = { disableSpreading: true, disableWriteBack: true, disableReinforce: true } as const;

async function traceFor(ws: string, args: { query: string; sourceTypes?: ("CALENDAR" | "GMAIL")[] }): Promise<{ trace: NarrowingTrace; n: number }> {
  let trace: NarrowingTrace | undefined;
  const passages = await runWithWorkspace(ws, () =>
    recall(ws, { query: args.query, ...(args.sourceTypes ? { sourceTypes: args.sourceTypes } : {}) }, prisma, undefined, {
      ...PROBE,
      onTrace: (t) => { trace = t; },
    }),
  );
  if (!trace) throw new Error("no trace emitted");
  return { trace, n: passages.length };
}

async function main(): Promise<void> {
  console.log("\n==== QUR STAGE 0.5 LIVE PROOF ====");
  const ws = await seedCalendarWorkspace();
  try {
    // A: a matching query grounds; the trace shows real candidates and a non-zero final.
    const a = await traceFor(ws, { query: "what meetings are coming up" });
    check(
      "A: matching query -> trace.denseCandidates > 0 AND final > 0 (data found, nothing wrongly cut)",
      a.trace.denseCandidates > 0 && a.trace.passages > 0,
      JSON.stringify(a.trace),
    );

    // B: the SAME query with an impossible floor (knob override) -> candidates exist but final is 0.
    // This is the "wrongly filtered" signal the trace exists to surface.
    __setRetrievalConfigForTests({ denseCeiling: -1, denseRescueDistance: -1, denseRescueTopK: 0 });
    const b = await traceFor(ws, { query: "what meetings are coming up" });
    __setRetrievalConfigForTests(null);
    check(
      "B: impossible floor (live config knob) -> denseCandidates > 0 but final === 0 (WRONGLY FILTERED, not no-data)",
      b.trace.denseCandidates > 0 && b.trace.passages === 0,
      JSON.stringify(b.trace),
    );

    // C: a source filter over a provider with NO data -> zero candidates WITH the filter flag set
    // (so the caller knows it was the filter / absence, not the floor).
    const c = await traceFor(ws, { query: "what meetings are coming up", sourceTypes: ["GMAIL"] });
    check(
      "C: GMAIL-filtered query (no gmail data) -> denseCandidates === 0 AND hadSourceOrDateFilter === true (NO DATA for that source)",
      c.trace.denseCandidates === 0 && c.trace.hadSourceOrDateFilter === true,
      JSON.stringify(c.trace),
    );
  } finally {
    __setRetrievalConfigForTests(null);
    try {
      await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
      await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
      await prisma.episode.deleteMany({ where: { workspaceId: ws } });
      await prisma.connection.deleteMany({ where: { workspaceId: ws } });
      await prisma.providerConnection.deleteMany({ where: { workspaceId: ws } });
      await prisma.workspace.deleteMany({ where: { id: ws } });
    } catch (e) {
      console.error("[cleanup] failed:", e);
    }
    await prisma.$disconnect();
  }
  console.log(`\n==== QUR STAGE 0.5 LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
