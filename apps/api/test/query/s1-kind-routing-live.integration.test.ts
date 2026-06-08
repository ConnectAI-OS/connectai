// Gated LIVE-model routing proof (S1, cohesive-query-planner). OPT-IN via OLLAMA_LIVE=1 so it
// never flakes normal CI, but it is a first-class, runnable suite check of S1's BEHAVIORAL claim
// that the deterministic unit tests cannot make: the REAL classifier prompt, routed through the
// REAL dispatchLLMCall (live qwen3.5), emits a structured_query filtering on the provider-agnostic
// `kind` (EMAIL_THREAD / CALENDAR_EVENT), NOT a hardcoded provider. The hermetic tests prove the
// compiler/GUC path for a hand-built kind plan; only this proves the MODEL's routing choice.
//
// Requires: a reachable Ollama with qwen3.5 AND a DATABASE_URL whose DB has >= 1 Workspace (the
// dispatchLLMCall budget gate reads checkWorkspaceBudget over the @connectai/database singleton).
// Run against the dev:stack DB:
//   OLLAMA_LIVE=1 COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest \
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   npx vitest run test/query/s1-kind-routing-live.integration.test.ts
//
// No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { prisma } from "@connectai/database";
import { dispatchLLMCall } from "@connectai/inference";
import { __CLASSIFIER_SYSTEM_FOR_TESTS } from "../../src/application/services/query/router.js";

const LIVE = process.env["OLLAMA_LIVE"] === "1";

interface PlanStep {
  tool?: string;
  args?: { filters?: Array<{ field?: string; value?: unknown }> };
}

/** Extract the structured_query filter list from the model's emitted JSON plan. */
function emittedFilters(text: string): Array<{ field?: string; value?: unknown }> {
  const fenced = text.replace(/```json|```/gi, "");
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  const plan = JSON.parse(fenced.slice(start, end + 1)) as { steps?: PlanStep[] };
  const sq = (plan.steps ?? []).find((s) => s.tool === "structured_query");
  return sq?.args?.filters ?? [];
}

describe.skipIf(!LIVE)("S1 live-model routing (kind, not hardcoded provider)", () => {
  async function routeFilters(
    workspaceId: string,
    question: string,
  ): Promise<Array<{ field?: string; value?: unknown }>> {
    const res = await dispatchLLMCall({
      workspaceId,
      system: __CLASSIFIER_SYSTEM_FOR_TESTS,
      messages: [
        {
          role: "user",
          content: `Today's date is ${new Date().toISOString()}.\n\nQuestion: ${question}\n\nReturn the JSON tool plan:`,
        },
      ],
      kind: "query",
      maxTokens: 512,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(`dispatch failed: ${JSON.stringify(res.error)}`);
    return emittedFilters(res.data.finalText);
  }

  it.each([
    ["how many emails did I receive this year", "EMAIL_THREAD"],
    ["how many meetings do I have this month", "CALENDAR_EVENT"],
  ])(
    'routes "%s" on kind=%s, with NO hardcoded provider filter',
    async (question, expectKind) => {
      const ws = await prisma.workspace.findFirst({ select: { id: true } });
      expect(ws, "DATABASE_URL has no Workspace; the budget gate needs one").not.toBeNull();
      const filters = await routeFilters(ws!.id, question);
      expect(filters.some((f) => f.field === "kind" && f.value === expectKind)).toBe(true);
      expect(filters.some((f) => f.field === "provider")).toBe(false);
    },
    120_000,
  );
});
