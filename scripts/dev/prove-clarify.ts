// End-to-end proof of S4 (clarify as a loop action) over the REAL pipeline: the dev DB, real Ollama
// embeddings (mxbai-embed-large) for retrieval, real Ollama compose (qwen3.5), and the actual
// routeAndAnswer entry. The DECIDER's decisions are scripted (the JUDGMENT to clarify is the model's,
// an S5/Anthropic-quality concern; S4 delivers the WIRING), but grounding + compose + freshness +
// RoutedClarify shaping are all REAL. Proves:
//   T1: an ambiguous turn -> RoutedClarify (a bounded question + chips), never dispatched/composed as a guess.
//   T2 (happy resume): priorTurnWasClarify + the decider answers -> a REAL grounded answer (resume works).
//   T3 (the bound): priorTurnWasClarify + the decider clarifies AGAIN -> `ambiguous` decline (no clarify loop).
//
// Run (against the dev:stack postgres + Ollama):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest OLLAMA_BASE_URL=http://localhost:11434 \
//   NODE_ENV=development npx tsx scripts/dev/prove-clarify.ts
// No em dashes (CLAUDE.md).
import { prisma } from "@connectai/database";
import { embed, dispatchLLMCall } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer, isClarify, type ChatTurn, type RouterDeps } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const NOW = new Date();

function ctxFor(workspaceId: string): AppContext {
  return { requestId: "req_prove_s4", actor: { userId: "usr_prove", workspaceId }, now: NOW } as unknown as AppContext;
}

// A deps whose DECIDER (LOOP MODE) replays a scripted decision queue (one per loop step), and whose
// COMPOSE delegates to the REAL Ollama model. So grounding + compose are real; only the REACH decision
// is scripted.
function scriptedDeps(decisions: unknown[]): RouterDeps {
  let i = 0;
  return {
    dispatchLLM: async (input) => {
      if (input.system.includes("LOOP MODE")) {
        const d = decisions[Math.min(i, decisions.length - 1)];
        i += 1;
        return { ok: true, data: { finalText: JSON.stringify(d), finishReason: "end_turn", contractOk: true, contractRetries: 0 } } as Awaited<ReturnType<typeof dispatchLLMCall>>;
      }
      return dispatchLLMCall(input);
    },
  };
}

const CLARIFY_DECISION = {
  intent: "clarify",
  question: "Which Acme do you mean, Acme Corp or Acme LLC?",
  options: [{ label: "Acme Corp", ref: "corp" }, { label: "Acme LLC", ref: "llc" }],
};
const ANSWER_DECISIONS = [{ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: "Acme Corp account owner" } }] }, { intent: "answer" }];

async function seedWorkspace(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "ClarifyProof" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "google_calendar" } })) ??
    (await prisma.connectorType.create({ data: { key: "google_calendar", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Google Calendar" } }));
  const conn = await prisma.connection.create({ data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} } });
  await prisma.providerConnection.create({ data: { workspaceId: ws.id, provider: "GOOGLE_CALENDAR", status: "READY" } });
  const episode = await prisma.episode.create({
    data: {
      workspaceId: ws.id, connectionId: conn.id, provider: "GOOGLE_CALENDAR", externalId: "acme-owner", kind: "CALENDAR_EVENT",
      occurredAt: NOW, breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: "acme-owner", permalink: "https://m/acme-owner" }, coverageState: "RECENT_WINDOW",
    },
  });
  const rawText = "Acme Corp account review. The Acme Corp account is owned by Dana Lee.";
  const chunk = await prisma.chunk.create({
    data: { workspaceId: ws.id, episodeId: episode.id, rawText, derivedText: rawText, breadcrumb: { provider: "GOOGLE_CALENDAR", externalId: "acme-owner", permalink: "https://m/acme-owner" }, tokenCount: rawText.split(/\s+/).length },
  });
  const embedded = await embed({ workspaceId: ws.id, texts: [rawText], model: "OLLAMA_EMBED" });
  if (!embedded.ok) throw new Error(`embed failed: ${JSON.stringify(embedded.error)}`);
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`,
    `emb_${chunk.id}`, ws.id, chunk.id, `[${embedded.data.vectors[0]!.join(",")}]`, embedded.data.model,
  );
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
  console.log(`\n==== CLARIFY PROOF (mode=loop) ====`);
  const ws = await seedWorkspace();

  try {
    // T1: an ambiguous question -> the decider clarifies -> RoutedClarify.
    const q1 = "Who owns the Acme account?";
    const r1 = await routeAndAnswer(ctxFor(ws), q1, { loopMode: "loop", deps: scriptedDeps([CLARIFY_DECISION]), priorTurns: [], priorTurnWasClarify: false });
    if (!r1.ok) throw new Error("T1 routeAndAnswer failed");
    check(
      "T1: an ambiguous turn returns a RoutedClarify (bounded question + chips), not a guess",
      !r1.data.declined && isClarify(r1.data) && r1.data.answer.includes("Acme") && r1.data.options.length === 2,
      `declined=${r1.data.declined} clarifying=${isClarify(r1.data)}\n  answer: ${r1.data.answer}\n  options: ${JSON.stringify(isClarify(r1.data) ? r1.data.options : [])}`,
    );
    const priorAfterClarify: ChatTurn[] = [{ question: q1, answer: r1.data.answer }];

    // T2 (happy resume): the prior turn was a clarify, and now the decider ANSWERS -> a REAL grounded answer.
    const r2 = await routeAndAnswer(ctxFor(ws), "The Corp one.", { loopMode: "loop", deps: scriptedDeps(ANSWER_DECISIONS), priorTurns: priorAfterClarify, priorTurnWasClarify: true });
    if (!r2.ok) throw new Error("T2 routeAndAnswer failed");
    check(
      "T2: the resume (priorTurnWasClarify + decider answers) returns a REAL grounded answer (Dana Lee), not a decline",
      !r2.data.declined && !isClarify(r2.data) && r2.data.answer.toLowerCase().includes("dana"),
      `declined=${r2.data.declined} clarifying=${isClarify(r2.data)}\n  answer: ${r2.data.answer}`,
    );

    // T3 (the bound): the prior turn was a clarify, and the decider clarifies AGAIN -> `ambiguous` decline.
    const r3 = await routeAndAnswer(ctxFor(ws), "Still not sure.", { loopMode: "loop", deps: scriptedDeps([CLARIFY_DECISION]), priorTurns: priorAfterClarify, priorTurnWasClarify: true });
    if (!r3.ok) throw new Error("T3 routeAndAnswer failed");
    check(
      "T3: a still-ambiguous resume that clarifies AGAIN declines `ambiguous` (one clarify per turn, no loop)",
      r3.data.declined && !isClarify(r3.data) && (r3.data as { reason?: string }).reason === "ambiguous",
      `declined=${r3.data.declined} reason=${(r3.data as { reason?: string }).reason}\n  answer: ${r3.data.answer}`,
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
      console.error("[cleanup] failed:", e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n==== CLARIFY PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
