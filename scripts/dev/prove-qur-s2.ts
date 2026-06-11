// Live app-proof for query-usability-redirection STAGE 2 (broad-first recall), over REAL Ollama
// embeddings (mxbai-embed-large) + the real recall cascade + the real routeAndAnswer entry point.
// Proves the four S2 properties observably:
//   A: the widened dense floor + topK admit MORE passages into compose than the old config (run the
//      SAME query under the old env-pinned config vs the new default; new >= old, and strictly more
//      when enough candidates exist).
//   B: the post-expand evidence-byte budget BITES: with a tiny COBRAIN_EVIDENCE_BYTE_BUDGET the total
//      passage text recall returns is bounded under it (so the wider net cannot blow up compose input).
//   C: faithfulness holds: routeAndAnswer for an on-topic question GROUNDS and cites real ids.
//   D: off-topic still DECLINES (compose INSUFFICIENT_EVIDENCE), never a fabricated answer.
//
// Run: DATABASE_URL=... COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest
//   OLLAMA_EMBED_MODEL=mxbai-embed-large OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development
//   npx tsx scripts/dev/prove-qur-s2.ts
// No em dashes (CLAUDE.md).
import { prisma, runWithWorkspace } from "@connectai/database";
import { embed } from "@connectai/inference";
import { recall } from "../../apps/api/src/application/services/retrieval/recall.js";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const NOW = new Date();
function ctxFor(workspaceId: string): AppContext {
  return { requestId: "req_prove_s2", actor: { userId: "usr_prove_s2", workspaceId }, now: NOW } as unknown as AppContext;
}

// 14 distinct-topic docs (more than topK=12) so the widened fan-out is observable.
const TOPICS = [
  "Q3 board offsite logistics at the lake house with strategy planning and budget review",
  "annual company kickoff 2027 strategy offsite aligning on OKRs and go to market",
  "customer refund policy thirty day window processed within five business days",
  "database outage incident report failed failover stale connection pool forty minutes",
  "hiring plan three backend engineers one designer payments onboarding teams",
  "marketing campaign launch for the spring product release and press outreach",
  "sales pipeline review enterprise deals in negotiation stage closing this quarter",
  "engineering roadmap migration to the new event bus and observability stack",
  "office relocation to the new downtown space lease signed move in next month",
  "security audit findings remediation plan for the access control review",
  "quarterly finance close revenue recognition and accounts receivable aging",
  "support ticket trends rising volume on billing export and date filter issues",
  "partnership agreement with the analytics vendor for embedded dashboards",
  "all hands meeting notes company OKR progress and the new performance framework",
];

async function seed(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QUR S2 Proof" } });
  const ct =
    (await prisma.connectorType.findFirst({ where: { key: "gmail" } })) ??
    (await prisma.connectorType.create({ data: { key: "gmail", mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: "Gmail" } }));
  const conn = await prisma.connection.create({ data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} } });
  for (let i = 0; i < TOPICS.length; i++) {
    const text = TOPICS[i]!;
    const ext = `doc-${i}`;
    const ep = await prisma.episode.create({ data: { workspaceId: ws.id, connectionId: conn.id, provider: "GMAIL", externalId: ext, kind: "EMAIL_THREAD", occurredAt: NOW, breadcrumb: { provider: "GMAIL", externalId: ext, permalink: `https://x/${ext}` }, coverageState: "RECENT_WINDOW" } });
    const chunk = await prisma.chunk.create({ data: { workspaceId: ws.id, episodeId: ep.id, rawText: text, derivedText: text, breadcrumb: { provider: "GMAIL", externalId: ext, permalink: `https://x/${ext}` }, tokenCount: text.split(/\s+/).length } });
    const e = await embed({ workspaceId: ws.id, texts: [text], model: "OLLAMA_EMBED" });
    if (!e.ok) throw new Error("embed fail");
    await prisma.$executeRawUnsafe(`INSERT INTO "Embedding" ("id","workspaceId","chunkId","vector","model","embeddingSource","createdAt") VALUES ($1,$2,$3,$4::vector,$5,'raw',now())`, `emb_${chunk.id}`, ws.id, chunk.id, `[${e.data.vectors[0]!.join(",")}]`, e.data.model);
  }
  return ws.id;
}

let pass = 0, fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail.replace(/\n/g, "\n  ")}`);
  ok ? pass++ : fail++;
}
const totalBytes = (ps: Array<{ text: string }>): number => ps.reduce((n, p) => n + Buffer.byteLength(p.text, "utf8"), 0);

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log("\n==== QUR STAGE 2 LIVE PROOF (broad-first recall) ====");
  const ws = await seed();
  const broad = "what do we have on company strategy, planning, and upcoming priorities";
  try {
    // A: widened config admits MORE passages than the old config (same query, same data).
    process.env["COBRAIN_RETRIEVAL_TOPK"] = "8";
    process.env["COBRAIN_DENSE_RESCUE_TOPK"] = "4";
    const oldPassages = await runWithWorkspace(ws, () => recall(ws, { query: broad }, prisma, undefined, { disableWriteBack: true, disableReinforce: true }, NOW));
    delete process.env["COBRAIN_RETRIEVAL_TOPK"];
    delete process.env["COBRAIN_DENSE_RESCUE_TOPK"];
    const newPassages = await runWithWorkspace(ws, () => recall(ws, { query: broad }, prisma, undefined, { disableWriteBack: true, disableReinforce: true }, NOW));
    check(
      "A: widened dense floor + topK admit MORE passages into compose than the old config",
      newPassages.length > oldPassages.length,
      `old(topK8,rescue4)=${oldPassages.length} passages -> new(topK12,rescue8)=${newPassages.length} passages`,
    );

    // B: the post-expand evidence-byte budget BITES (tiny budget bounds total passage bytes).
    process.env["COBRAIN_EVIDENCE_BYTE_BUDGET"] = "600";
    const budgeted = await runWithWorkspace(ws, () => recall(ws, { query: broad }, prisma, undefined, { disableWriteBack: true, disableReinforce: true }, NOW));
    delete process.env["COBRAIN_EVIDENCE_BYTE_BUDGET"];
    const budgetedBytes = totalBytes(budgeted);
    check(
      "B: the post-expand evidence-byte budget bounds total passage bytes (wider net cannot blow up compose)",
      budgetedBytes <= 600 && budgeted.length < newPassages.length,
      `budget=600 -> totalBytes=${budgetedBytes}, passages=${budgeted.length} (vs unbudgeted ${newPassages.length})`,
    );

    // C: faithfulness holds: an on-topic question that routes to semantic_search over the seeded raw
    // chunks GROUNDS and cites real ids. (A policy-intent question would route to lookup_policy, which
    // needs a synthesized policy fact this raw-only corpus does not seed; that is correct behavior, so
    // we ask a fact-filter question the raw substrate can answer.)
    const r1 = await routeAndAnswer(ctxFor(ws), "What happened with the database outage incident?", {});
    if (!r1.ok) throw new Error("routeAndAnswer (C) failed: " + JSON.stringify(r1.error));
    check(
      "C: an on-topic question GROUNDS and cites real evidence (faithfulness gate holds)",
      !r1.data.declined && r1.data.citations.length > 0 && /outage|failover|connection pool|database/i.test(r1.data.answer),
      `declined=${r1.data.declined} citations=${r1.data.citations.length}\n  answer: ${r1.data.answer.slice(0, 240)}`,
    );

    // D: off-topic still declines (no fabrication despite the wider, more-permissive net).
    const r2 = await routeAndAnswer(ctxFor(ws), "what is the recipe for sourdough bread", {});
    if (!r2.ok) throw new Error("routeAndAnswer (D) failed: " + JSON.stringify(r2.error));
    check(
      "D: an off-topic question still DECLINES (compose INSUFFICIENT_EVIDENCE, no fabrication)",
      r2.data.declined === true,
      `declined=${r2.data.declined} reason=${(r2.data as { reason?: string }).reason}\n  answer: ${r2.data.answer.slice(0, 200)}`,
    );
  } finally {
    await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
    await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
    await prisma.episode.deleteMany({ where: { workspaceId: ws } });
    await prisma.connection.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.deleteMany({ where: { id: ws } });
    await prisma.$disconnect();
  }
  console.log(`\n==== QUR STAGE 2 LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
