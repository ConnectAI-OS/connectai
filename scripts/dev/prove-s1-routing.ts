// S1 app-proof (cohesive-query-planner): a LIVE-model proof that the worktree's
// real classifier prompt routes content-type questions on the provider-agnostic
// `kind`, NOT a hardcoded provider. Uses the actual __CLASSIFIER_SYSTEM_FOR_TESTS
// from router.ts + the real dispatchLLMCall against local Ollama (qwen3.5). No tool
// execution: we inspect the EMITTED plan (the routing decision is the S1 deliverable).
//
// Run (against the dev:stack postgres so the budget gate finds a workspace):
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest \
//   npx tsx scripts/dev/prove-s1-routing.ts
import { prisma } from "@connectai/database";
import { dispatchLLMCall } from "@connectai/inference";
import { __CLASSIFIER_SYSTEM_FOR_TESTS } from "../../apps/api/src/application/services/query/router.js";

interface PlanStep {
  tool?: string;
  args?: { source?: string; filters?: Array<{ field?: string; op?: string; value?: unknown }> };
}

function extractPlan(text: string): { steps: PlanStep[] } {
  const fenced = text.replace(/```json|```/gi, "");
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  return JSON.parse(fenced.slice(start, end + 1)) as { steps: PlanStep[] };
}

async function routeQuestion(workspaceId: string, question: string): Promise<PlanStep[]> {
  const todayIso = new Date().toISOString();
  const res = await dispatchLLMCall({
    workspaceId,
    system: __CLASSIFIER_SYSTEM_FOR_TESTS,
    messages: [{ role: "user", content: `Today's date is ${todayIso}.\n\nQuestion: ${question}\n\nReturn the JSON tool plan:` }],
    kind: "query",
    maxTokens: 512,
  });
  if (!res.ok) throw new Error(`dispatch failed: ${JSON.stringify(res.error)}`);
  return extractPlan(res.data.finalText).steps ?? [];
}

function structuredFilters(steps: PlanStep[]): Array<{ field?: string; value?: unknown }> {
  const sq = steps.find((s) => s.tool === "structured_query");
  return sq?.args?.filters ?? [];
}

async function main(): Promise<void> {
  const ws = await prisma.workspace.findFirst({ select: { id: true, name: true } });
  if (!ws) throw new Error("no workspace in the dev DB; start dev:stack (optionally COBRAIN_SEED_DEMO=1)");
  console.log(`workspace: ${ws.id} (${ws.name})`);

  const breakdown = await prisma.episode.groupBy({
    by: ["kind", "provider"],
    _count: { _all: true },
  });
  console.log("episode kind/provider breakdown:", JSON.stringify(breakdown.map((b) => ({ kind: b.kind, provider: b.provider, n: b._count._all }))));

  const cases: Array<{ q: string; expectKind: string }> = [
    { q: "how many emails did I receive this year", expectKind: "EMAIL_THREAD" },
    { q: "how many meetings do I have this month", expectKind: "CALENDAR_EVENT" },
  ];

  let allPass = true;
  for (const { q, expectKind } of cases) {
    const steps = await routeQuestion(ws.id, q);
    const filters = structuredFilters(steps);
    const fields = filters.map((f) => f.field);
    const hasKind = filters.some((f) => f.field === "kind" && f.value === expectKind);
    const hasProvider = filters.some((f) => f.field === "provider");
    const pass = hasKind && !hasProvider;
    allPass = allPass && pass;
    console.log(
      `\nQ: "${q}"\n  tools: ${steps.map((s) => s.tool).join(", ")}\n  structured_query filter fields: ${JSON.stringify(fields)}\n  filters: ${JSON.stringify(filters)}\n  -> kind=${expectKind}? ${hasKind} | provider-hardcoded? ${hasProvider} | ${pass ? "PASS" : "FAIL"}`,
    );
  }

  console.log(`\nS1 ROUTING PROOF: ${allPass ? "PASS (live model routes on kind, no hardcoded provider)" : "FAIL"}`);
  await prisma.$disconnect();
  if (!allPass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
