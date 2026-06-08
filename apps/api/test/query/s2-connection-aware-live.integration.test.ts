// Gated LIVE-model proof (S2). OPT-IN via OLLAMA_LIVE=1. Proves the connection-aware classifier
// prompt (the real CLASSIFIER_SYSTEM + the dynamic connection block) makes a live qwen3.5 emit the
// right META-intent: list_connections for "what's connected", and a calendar-needing question on a
// workspace with NO calendar either flags capability_gap(CALENDAR_EVENT) or emits a kind=CALENDAR_EVENT
// structured_query (which the router then turns into a capability-gap). The deterministic gap + the
// router short-circuits are proven hermetically in capability-gap.unit.test.ts; this proves the prompt.
//
// Requires Ollama (qwen3.5) + a DATABASE_URL with >= 1 Workspace (the budget gate). Run:
//   OLLAMA_LIVE=1 COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest \
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   npx vitest run test/query/s2-connection-aware-live.integration.test.ts
//
// No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { prisma, EpisodeKind } from "@connectai/database";
import { dispatchLLMCall } from "@connectai/inference";
import {
  __CLASSIFIER_SYSTEM_FOR_TESTS,
  __CLASSIFIER_USER_FOR_TESTS,
} from "../../src/application/services/query/router.js";
import { buildConnectionContextBlock } from "../../src/application/services/query/connection-context.js";

const LIVE = process.env["OLLAMA_LIVE"] === "1";

// A workspace with NOTHING connected (so any data-needing question is a capability gap).
const EMPTY_CONTEXT = { connected: [], availableKinds: new Set<EpisodeKind>() };

interface Plan {
  intent?: string;
  neededKind?: string;
  steps?: Array<{ tool?: string; args?: { filters?: Array<{ field?: string; value?: unknown }> } }>;
}

function parse(text: string): Plan {
  const fenced = text.replace(/```json|```/gi, "");
  return JSON.parse(fenced.slice(fenced.indexOf("{"), fenced.lastIndexOf("}") + 1)) as Plan;
}

describe.skipIf(!LIVE)("S2 connection-aware live routing", () => {
  async function route(question: string): Promise<Plan> {
    const ws = await prisma.workspace.findFirst({ select: { id: true } });
    expect(ws, "DATABASE_URL has no Workspace").not.toBeNull();
    const res = await dispatchLLMCall({
      workspaceId: ws!.id,
      system: __CLASSIFIER_SYSTEM_FOR_TESTS + buildConnectionContextBlock(EMPTY_CONTEXT),
      messages: [{ role: "user", content: __CLASSIFIER_USER_FOR_TESTS(question, new Date().toISOString()) }],
      kind: "query",
      maxTokens: 512,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("dispatch failed");
    return parse(res.data.finalText);
  }

  it('routes "what is connected?" to the list_connections meta-intent', async () => {
    const plan = await route("what is connected to this workspace?");
    expect(plan.intent).toBe("list_connections");
  }, 120_000);

  it('a calendar question with nothing connected flags a capability gap (meta-intent or a CALENDAR_EVENT plan the router gaps)', async () => {
    const plan = await route("what is my schedule like today?");
    const metaGap = plan.intent === "capability_gap" && plan.neededKind === "CALENDAR_EVENT";
    const kindPlan = (plan.steps ?? []).some((s) =>
      (s.args?.filters ?? []).some((f) => f.field === "kind" && f.value === "CALENDAR_EVENT"),
    );
    expect(metaGap || kindPlan, `expected a capability gap signal, got ${JSON.stringify(plan)}`).toBe(true);
  }, 120_000);
});
