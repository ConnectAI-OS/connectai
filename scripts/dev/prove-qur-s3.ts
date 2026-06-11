// Live app-proof for query-usability-redirection STAGE 3a (best-effort-with-caveat + thin floor), over
// the REAL pipeline: dev DB, REAL Ollama embeddings (so the dense `relevance` the thin floor reads is a
// genuine cosine sim), the real recall cascade, and the real routeAndAnswer. The COMPOSE model is SEEDED
// (the eval-harness pattern) so we can deterministically force the primary compose to decline and observe
// the D1 thin-floor decision, while retrieval + relevance stay real. Proves the three terminal states:
//   A: primary compose grounds -> a CLEAN answer (no caveat).
//   B: primary compose says INSUFFICIENT_EVIDENCE but best-candidate relevance >= the thin floor -> a
//      BEST-EFFORT answer carrying the fixed CAVEAT (the rescue compose grounds; faithfulness holds).
//   C: primary compose says INSUFFICIENT_EVIDENCE but relevance is BELOW the (raised) thin floor -> an
//      HONEST DECLINE (no rescue, no caveat). The floor gate is load-bearing.
//
// Run: DATABASE_URL=... COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest
//   OLLAMA_EMBED_MODEL=mxbai-embed-large OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development
//   npx tsx scripts/dev/prove-qur-s3.ts
// No em dashes (CLAUDE.md).
import { prisma } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer, type RouterDeps } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const NOW = new Date();
function ctxFor(workspaceId: string): AppContext {
  return { requestId: "req_prove_s3", actor: { userId: "usr_prove_s3", workspaceId }, now: NOW } as unknown as AppContext;
}

const DOC = "Incident report: the primary database had a 40 minute outage on Tuesday due to a failed failover; the root cause was a stale connection pool, and the on-call engineer restarted the replica.";
const QUESTION = "what happened in the database outage incident";

const okOut = (finalText: string) => ({ ok: true as const, data: { finalText, finishReason: "end_turn" as const, contractOk: true, contractRetries: 0 } });
const idsIn = (s: string): string[] => Array.from(s.matchAll(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]*)/g), (m) => m[1] as string);

// Seeded dispatch: real classifier plan (semantic_search over the real question), but a CONTROLLED
// compose. `primary` decides whether the primary COMPOSE_SYSTEM grounds or says INSUFFICIENT; the rescue
// BESTEFFORT_COMPOSE_SYSTEM always grounds (echoes the evidence ids) so we observe the caveat path.
function seededDeps(primary: "ground" | "insufficient"): RouterDeps {
  return {
    dispatchLLM: async (input) => {
      const sys = input.system;
      const text = input.messages.map((m) => m.content).join("\n");
      if (sys.includes("query ROUTER")) {
        return okOut(JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: QUESTION, topK: 10 } }] }));
      }
      const ids = idsIn(text);
      // The rescue compose (BESTEFFORT_COMPOSE_SYSTEM contains "THIN or only").
      if (sys.includes("THIN or only")) {
        return okOut(ids.length > 0 ? `Best-effort: a database outage occurred. ${ids.map((i) => `[${i}]`).join(" ")}` : "INSUFFICIENT_EVIDENCE");
      }
      // The primary compose (COMPOSE_SYSTEM).
      if (primary === "insufficient") return okOut("INSUFFICIENT_EVIDENCE");
      return okOut(ids.length > 0 ? `The database had an outage. ${ids.map((i) => `[${i}]`).join(" ")}` : "INSUFFICIENT_EVIDENCE");
    },
  };
}

async function seed(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QUR S3 Proof" } });
  const ct = (await prisma.connectorType.findFirst({ where: { key: "gmail" } })) ?? (await prisma.connectorType.create({ data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" } }));
  const conn = await prisma.connection.create({ data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} } });
  const ep = await prisma.episode.create({ data: { workspaceId: ws.id, connectionId: conn.id, provider: "GMAIL", externalId: "doc-outage", kind: "EMAIL_THREAD", occurredAt: NOW, breadcrumb: { provider: "GMAIL", externalId: "doc-outage", permalink: "https://x/doc-outage" }, coverageState: "RECENT_WINDOW" } });
  const chunk = await prisma.chunk.create({ data: { workspaceId: ws.id, episodeId: ep.id, rawText: DOC, derivedText: DOC, breadcrumb: { provider: "GMAIL", externalId: "doc-outage", permalink: "https://x/doc-outage" }, tokenCount: DOC.split(/\s+/).length } });
  const e = await embed({ workspaceId: ws.id, texts: [DOC], model: "OLLAMA_EMBED" });
  if (!e.ok) throw new Error("embed fail");
  await prisma.$executeRawUnsafe(`INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`, `emb_${chunk.id}`, ws.id, chunk.id, `[${e.data.vectors[0]!.join(",")}]`, e.data.model);
  return ws.id;
}

let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail.replace(/\n/g, "\n  ")}`);
  ok ? pass++ : fail++;
}
const caveatOf = (d: unknown): string | undefined => (d as { caveat?: string }).caveat;

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log("\n==== QUR STAGE 3a LIVE PROOF (best-effort-with-caveat + thin floor) ====");
  const ws = await seed();
  try {
    // A: primary grounds -> clean answer, NO caveat.
    const a = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("ground"), loopMode: "oneshot" });
    if (!a.ok) throw new Error("A failed: " + JSON.stringify(a.error));
    check("A: a confident (grounded) answer carries NO caveat", !a.data.declined && caveatOf(a.data) === undefined && a.data.citations.length > 0,
      `declined=${a.data.declined} caveat=${caveatOf(a.data)} citations=${a.data.citations.length}\n  answer: ${a.data.answer.slice(0, 160)}`);

    // B: primary INSUFFICIENT + relevance >= thin floor (0.5 default) -> best-effort with CAVEAT.
    const b = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("insufficient"), loopMode: "oneshot" });
    if (!b.ok) throw new Error("B failed: " + JSON.stringify(b.error));
    check("B: primary declines but relevance >= floor -> a BEST-EFFORT answer with the fixed caveat",
      !b.data.declined && typeof caveatOf(b.data) === "string" && /best-effort/i.test(caveatOf(b.data) ?? "") && b.data.citations.length > 0,
      `declined=${b.data.declined} caveat="${caveatOf(b.data)}" citations=${b.data.citations.length}\n  answer: ${b.data.answer.slice(0, 160)}`);

    // C: primary INSUFFICIENT + relevance BELOW a raised floor -> honest decline, NO caveat, NO rescue.
    process.env["COBRAIN_THIN_RELEVANCE_FLOOR"] = "0.95";
    const c = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("insufficient"), loopMode: "oneshot" });
    delete process.env["COBRAIN_THIN_RELEVANCE_FLOOR"];
    if (!c.ok) throw new Error("C failed: " + JSON.stringify(c.error));
    check("C: primary declines and relevance < floor -> HONEST DECLINE (no caveat, no best-effort)",
      c.data.declined === true && caveatOf(c.data) === undefined,
      `declined=${c.data.declined} reason=${(c.data as { reason?: string }).reason} caveat=${caveatOf(c.data)}\n  answer: ${c.data.answer.slice(0, 160)}`);
  } finally {
    await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
    await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
    await prisma.episode.deleteMany({ where: { workspaceId: ws } });
    await prisma.connection.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.deleteMany({ where: { id: ws } });
    await prisma.$disconnect();
  }
  console.log(`\n==== QUR STAGE 3a LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
