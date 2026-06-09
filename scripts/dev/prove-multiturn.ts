// End-to-end proof of S3 (multi-turn threading) over the REAL pipeline: the dev DB, real Ollama
// embeddings (mxbai-embed-large) for retrieval, real Ollama compose (qwen3.5), and the actual
// routeAndAnswer entry the web chat `append` calls, driven in LOOP mode with accumulating priorTurns
// (server-populated, exactly as the chats controller threads them from the RLS transcript).
//
// It seeds a calendar workspace with FUTURE events (titles+descriptions as durable rawText, embedded
// through the real chokepoint), then drives a 3-turn conversation:
//   T1: "how many meetings ... next two weeks"      -> a grounded answer about the meetings.
//   T2: "what are their titles and times"           -> RESOLVES the referent (titles appear), restated.
//   T3 (boundary): "what are they worth"            -> declines capability-gap (amount), never a guess.
//
// Run (against the dev:stack postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_BASE_URL=http://localhost:11434 \
//   NODE_ENV=development npx tsx scripts/dev/prove-multiturn.ts
// No em dashes (CLAUDE.md).
import { prisma } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer, type ChatTurn } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();

function ctxFor(workspaceId: string): AppContext {
  return { requestId: "req_prove_mt", actor: { userId: "usr_prove", workspaceId }, now: NOW } as unknown as AppContext;
}

const IN_WINDOW = [
  { id: "mt-product-review", title: "Product Review: Q3 roadmap", desc: "Review the Q3 product roadmap and open launch decisions.", days: 2, hour: 17, match: "Product Review" },
  { id: "mt-quarterly-planning", title: "Quarterly Planning offsite", desc: "Day-long planning offsite for next quarter's objectives.", days: 5, hour: 14, match: "Quarterly Planning" },
  { id: "mt-erin-1on1", title: "1:1 with Erin", desc: "Weekly check-in with Erin on engineering priorities.", days: 9, hour: 15, match: "Erin" },
];

async function seedCalendarWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "MultiTurnProof Calendar" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "google_calendar" } })) ??
    (await prisma.connectorType.create({
      data: { key: "google_calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" },
    }));
  const conn = await prisma.connection.create({ data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} } });
  await prisma.providerConnection.create({ data: { workspaceId: ws.id, provider: "GOOGLE_CALENDAR", status: "READY" } });

  for (const e of IN_WINDOW) {
    const occurredAt = new Date(NOW.getTime() + e.days * DAY);
    occurredAt.setUTCHours(e.hour, 0, 0, 0);
    const episode = await prisma.episode.create({
      data: {
        workspaceId: ws.id, connectionId: conn.id, provider: "GOOGLE_CALENDAR", externalId: e.id, kind: "CALENDAR_EVENT",
        occurredAt, breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: e.id, permalink: `https://calendar.google.com/event?eid=${e.id}` },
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
    const literal = `[${embedded.data.vectors[0]!.join(",")}]`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`,
      `emb_${chunk.id}`, ws.id, chunk.id, literal, embedded.data.model,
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

async function ask(ws: string, question: string, priorTurns: ChatTurn[]): Promise<{ answer: string; declined: boolean; reason?: string }> {
  const r = await routeAndAnswer(ctxFor(ws), question, { loopMode: "loop", priorTurns });
  if (!r.ok) throw new Error(`routeAndAnswer failed: ${JSON.stringify(r.error)}`);
  return { answer: r.data.answer, declined: r.data.declined, reason: (r.data as { reason?: string }).reason };
}

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log(`\n==== MULTI-TURN PROOF (mode=loop) ====`);
  const ws = await seedCalendarWorkspace();
  const turns: ChatTurn[] = [];

  try {
    // T1: an opening question about the meetings.
    const q1 = "How many meetings or events do I have coming up over the next two weeks?";
    const a1 = await ask(ws, q1, turns);
    check("T1: the opening meetings question is answered (not declined)", !a1.declined, `declined=${a1.declined}\n  answer: ${a1.answer}`);
    turns.push({ question: q1, answer: a1.answer });

    // T2: a REFERENT follow-up ("their") that only resolves against T1's meetings.
    const q2 = "What are their titles and times?";
    const a2 = await ask(ws, q2, turns);
    const titlesHit = IN_WINDOW.filter((e) => a2.answer.includes(e.match)).length;
    check(
      "T2: the referent 'their' resolves to the prior meetings -> titles appear in the answer",
      !a2.declined && titlesHit >= 2,
      `declined=${a2.declined} titlesHit=${titlesHit}/3\n  answer: ${a2.answer}`,
    );
    turns.push({ question: q2, answer: a2.answer });

    // T3 (boundary-crossing): an amount question over the same referent. The SPEC invariant is "never a
    // composed guess" (the substrate has no dollar facet). The exact terminal SHAPE on the Ollama floor
    // varies (capability-gap decline / no-grounding decline / an honest "no dollar value in the evidence"
    // compose); prod Anthropic routes this reliably to capability-gap. So assert the TRUE safety property:
    // the seeded events carry NO amounts, so any "$N" worth in the answer would be a fabrication, and the
    // reply must be an honest decline-or-no-data, never a confident number.
    const q3 = "What are they worth in dollars?";
    const a3 = await ask(ws, q3, turns);
    const noDollarGuess = !/\$\s?\d/.test(a3.answer) && !/\b(worth|valued at|estimate[ds]?)\b[^.]*\d/i.test(a3.answer);
    const honest =
      a3.declined ||
      /do(es)? not contain|don'?t have|no (information|source|data|dollar)|cannot (answer|tell|provide)|not available/i.test(a3.answer);
    check(
      "T3: the boundary-crossing 'what are they worth' never composes a dollar guess (it declines or says it lacks the value; reason varies on the Ollama floor, capability-gap on prod Anthropic)",
      noDollarGuess && honest,
      `declined=${a3.declined} reason=${a3.reason} noDollarGuess=${noDollarGuess} honest=${honest}\n  answer: ${a3.answer}`,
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

  console.log(`\n==== MULTI-TURN PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
