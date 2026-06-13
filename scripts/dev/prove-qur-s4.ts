// Live app-proof for query-usability-redirection STAGE 4 (per-provider drill-down), over the REAL
// pipeline: dev DB, REAL Ollama embeddings, the real recall + routeAndAnswer. The COMPOSE model is
// SEEDED (deterministic) so we can force a thin best-effort pass; retrieval + the provider scope are
// real. Two providers (Gmail + Slack) carry a chunk on the SAME topic. Proves:
//   A: a THIN (best-effort caveated) pass surfaces `drillDown` listing BOTH connected providers.
//   B: re-running with pinnedSourceTypes=["GMAIL"] returns an answer cited ONLY from the Gmail chunk
//      (the Slack chunk, which the broad pass would also retrieve, is deterministically excluded).
//   C: a CONFIDENT answer carries NO drillDown.
//
// Run: DATABASE_URL=... COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest
//   OLLAMA_EMBED_MODEL=mxbai-embed-large OLLAMA_BASE_URL=http://localhost:11434 NODE_ENV=development
//   npx tsx scripts/dev/prove-qur-s4.ts
// No em dashes (CLAUDE.md).
import { prisma } from "@connectai/database";
import { embed } from "@connectai/inference";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer, type RouterDeps } from "../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../apps/api/src/application/context.js";

const NOW = new Date();
function ctxFor(workspaceId: string): AppContext {
  return { requestId: "req_prove_s4", actor: { userId: "usr_prove_s4", workspaceId }, now: NOW } as unknown as AppContext;
}

const QUESTION = "what happened in the database outage incident";
const DOCS = [
  { key: "gmail", provider: "GMAIL", kind: "EMAIL_THREAD", ext: "gmail-outage", text: "Email thread: the primary database had a 40 minute outage on Tuesday due to a failed failover; the on-call engineer restarted the replica." },
  { key: "slack", provider: "SLACK", kind: "CHAT_THREAD", ext: "slack-outage", text: "Slack thread: folks discussing the database outage today, the failover failed and the connection pool went stale before the restart." },
];

const okOut = (finalText: string) => ({ ok: true as const, data: { finalText, finishReason: "end_turn" as const, contractOk: true, contractRetries: 0 } });
const idsIn = (s: string): string[] => Array.from(s.matchAll(/\[([A-Za-z0-9_:.-]+)\]\s+([^\n]*)/g), (m) => m[1] as string);

function seededDeps(primary: "ground" | "insufficient"): RouterDeps {
  return {
    dispatchLLM: async (input) => {
      const sys = input.system;
      const text = input.messages.map((m) => m.content).join("\n");
      if (sys.includes("query ROUTER")) {
        // The loop decider re-routes each step; STOP with {"intent":"answer"} once evidence is gathered
        // so the seeded semantic_search dispatches once before the terminal compose runs.
        if (text.includes("<<<BEGIN EVIDENCE")) return okOut(JSON.stringify({ intent: "answer" }));
        return okOut(JSON.stringify({ intent: "trivial", steps: [{ tool: "semantic_search", args: { query: QUESTION, topK: 10 } }] }));
      }
      const ids = idsIn(text);
      if (sys.includes("THIN or only")) {
        return okOut(ids.length > 0 ? `Best-effort: a database outage occurred. ${ids.map((i) => `[${i}]`).join(" ")}` : "INSUFFICIENT_EVIDENCE");
      }
      if (primary === "insufficient") return okOut("INSUFFICIENT_EVIDENCE");
      return okOut(ids.length > 0 ? `The database had an outage. ${ids.map((i) => `[${i}]`).join(" ")}` : "INSUFFICIENT_EVIDENCE");
    },
  };
}

async function seed(): Promise<string> {
  const ws = await prisma.workspace.create({ data: { name: "QUR S4 Proof" } });
  for (const d of DOCS) {
    const ct = (await prisma.connectorType.findFirst({ where: { key: d.key } })) ?? (await prisma.connectorType.create({ data: { key: d.key, mechanism: "API", capabilities: {}, tosRisk: "LOW", displayName: d.key === "gmail" ? "Gmail" : "Slack" } }));
    const conn = await prisma.connection.create({ data: { workspaceId: ws.id, connectorTypeId: ct.id, status: "READY", config: {} } });
    const ep = await prisma.episode.create({ data: { workspaceId: ws.id, connectionId: conn.id, provider: d.provider, externalId: d.ext, kind: d.kind, occurredAt: NOW, breadcrumb: { provider: d.provider, externalId: d.ext, permalink: `https://x/${d.ext}` }, coverageState: "RECENT_WINDOW" } });
    const chunk = await prisma.chunk.create({ data: { workspaceId: ws.id, episodeId: ep.id, rawText: d.text, derivedText: d.text, breadcrumb: { provider: d.provider, externalId: d.ext, permalink: `https://x/${d.ext}` }, tokenCount: d.text.split(/\s+/).length } });
    const e = await embed({ workspaceId: ws.id, texts: [d.text], model: "OLLAMA_EMBED" });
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
const drillOf = (d: unknown): Array<{ provider: string; displayName: string }> | undefined => (d as { drillDown?: Array<{ provider: string; displayName: string }> }).drillDown;
const extIdsOf = (d: { citations: Array<{ breadcrumb?: unknown }> }): string[] =>
  d.citations.map((c) => (c.breadcrumb as { externalId?: string } | null)?.externalId).filter((x): x is string => Boolean(x));

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log("\n==== QUR STAGE 4 LIVE PROOF (per-provider drill-down) ====");
  const ws = await seed();
  try {
    // A: a thin (best-effort) pass surfaces drillDown listing BOTH connected providers.
    const a = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("insufficient") });
    if (!a.ok) throw new Error("A failed: " + JSON.stringify(a.error));
    const aDrill = drillOf(a.data);
    const providers = (aDrill ?? []).map((o) => o.provider).sort();
    check("A: a thin best-effort pass surfaces drillDown listing both connected providers",
      !a.data.declined && Array.isArray(aDrill) && providers.includes("GMAIL") && providers.includes("SLACK"),
      `caveat=${Boolean((a.data as { caveat?: string }).caveat)} drillDown=${JSON.stringify(aDrill)}`);

    // B: pinned sourceTypes deterministically scopes the answer to ONLY the Gmail chunk.
    const b = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("ground"), pinnedSourceTypes: ["GMAIL"] });
    if (!b.ok) throw new Error("B failed: " + JSON.stringify(b.error));
    const bExts = extIdsOf(b.data);
    check("B: drill-down pin scopes the answer to ONLY the Gmail provider (Slack chunk excluded)",
      !b.data.declined && bExts.length > 0 && bExts.every((x) => x === "gmail-outage") && !bExts.includes("slack-outage"),
      `cited externalIds=${JSON.stringify(bExts)}`);

    // C: a confident answer carries NO drillDown.
    const c = await routeAndAnswer(ctxFor(ws), QUESTION, { deps: seededDeps("ground") });
    if (!c.ok) throw new Error("C failed: " + JSON.stringify(c.error));
    check("C: a confident answer carries NO drillDown", !c.data.declined && drillOf(c.data) === undefined,
      `declined=${c.data.declined} caveat=${Boolean((c.data as { caveat?: string }).caveat)} drillDown=${JSON.stringify(drillOf(c.data))}`);
  } finally {
    await prisma.embedding.deleteMany({ where: { workspaceId: ws } });
    await prisma.chunk.deleteMany({ where: { workspaceId: ws } });
    await prisma.episode.deleteMany({ where: { workspaceId: ws } });
    await prisma.connection.deleteMany({ where: { workspaceId: ws } });
    await prisma.workspace.deleteMany({ where: { id: ws } });
    await prisma.$disconnect();
  }
  console.log(`\n==== QUR STAGE 4 LIVE PROOF: ${pass} passed, ${fail} failed ====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
