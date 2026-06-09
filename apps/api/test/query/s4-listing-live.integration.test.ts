// Gated LIVE-model proof (S4). OPT-IN via OLLAMA_LIVE=1. Proves the real classifier prompt routes a
// time-bounded LISTING question ("what meetings do I have coming up over the next two weeks") to
// semantic_search WITH a forward dateFrom/dateTo window (the model resolving "next two weeks" against
// today's date), when a calendar IS connected. The titles+times rendering is proven hermetically in
// s4-listing.unit.test.ts; the full end-to-end answer is proven on dev:stack.
//
// Requires Ollama (qwen3.5) + a DATABASE_URL with >= 1 Workspace (budget gate). Run:
//   OLLAMA_LIVE=1 COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_MODEL=qwen3.5:latest \
//   DATABASE_URL='postgresql://postgres:postgres@localhost:5432/cobrain_dev?schema=public' \
//   npx vitest run test/query/s4-listing-live.integration.test.ts
// No em dashes (CLAUDE.md).
import { describe, expect, it } from "vitest";
import { prisma, EpisodeKind, ExternalProvider } from "@connectai/database";
import { dispatchLLMCall } from "@connectai/inference";
import {
  __CLASSIFIER_SYSTEM_FOR_TESTS,
  __CLASSIFIER_USER_FOR_TESTS,
} from "../../src/application/services/query/router.js";
import {
  buildConnectionContextBlock,
  type ConnectionContext,
} from "../../src/application/services/query/connection-context.js";

const LIVE = process.env["OLLAMA_LIVE"] === "1";

// A workspace WITH a calendar connected (so the capability check passes and the model routes a query).
const CALENDAR_CONNECTED: ConnectionContext = {
  connected: [
    {
      provider: ExternalProvider.GOOGLE_CALENDAR,
      displayName: "Google Calendar",
      kinds: [EpisodeKind.CALENDAR_EVENT],
      status: "READY",
    },
  ],
  availableKinds: new Set([EpisodeKind.CALENDAR_EVENT]),
};

interface Plan {
  intent?: string;
  steps?: Array<{ tool?: string; args?: { dateFrom?: string; dateTo?: string } }>;
}

function parse(text: string): Plan {
  const fenced = text.replace(/```json|```/gi, "");
  return JSON.parse(fenced.slice(fenced.indexOf("{"), fenced.lastIndexOf("}") + 1)) as Plan;
}

describe.skipIf(!LIVE)("S4 listing live routing", () => {
  it('routes "what meetings do I have coming up over the next two weeks" to semantic_search with a forward date window', async () => {
    const ws = await prisma.workspace.findFirst({ select: { id: true } });
    expect(ws, "DATABASE_URL has no Workspace").not.toBeNull();
    const today = new Date("2026-06-08T00:00:00Z");
    const res = await dispatchLLMCall({
      workspaceId: ws!.id,
      system: __CLASSIFIER_SYSTEM_FOR_TESTS + buildConnectionContextBlock(CALENDAR_CONNECTED),
      messages: [
        {
          role: "user",
          content: __CLASSIFIER_USER_FOR_TESTS(
            "What meetings or events do I have coming up on my calendar over the next two weeks?",
            today.toISOString(),
          ),
        },
      ],
      kind: "query",
      maxTokens: 512,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const plan = parse(res.data.finalText);
    const sem = (plan.steps ?? []).find((s) => s.tool === "semantic_search");
    expect(sem, `expected a semantic_search step, got ${JSON.stringify(plan)}`).toBeDefined();
    // A FORWARD window: dateFrom around today, dateTo after it (the "next two weeks" the model resolved).
    expect(sem!.args?.dateFrom, "dateFrom should be set").toBeTruthy();
    expect(sem!.args?.dateTo, "dateTo should be set").toBeTruthy();
    const from = new Date(sem!.args!.dateFrom!);
    const to = new Date(sem!.args!.dateTo!);
    expect(to.getTime()).toBeGreaterThan(from.getTime()); // a real forward window
    expect(to.getTime()).toBeGreaterThan(today.getTime()); // reaches into the future
    // dateFrom is around today (within a day), and the window is a sane "next two weeks"-ish span
    // (7-31 days), so the test actually pins the relative-time resolution, not just any forward range.
    const dayMs = 24 * 60 * 60 * 1000;
    expect(Math.abs(from.getTime() - today.getTime())).toBeLessThanOrEqual(1.5 * dayMs);
    const spanDays = (to.getTime() - from.getTime()) / dayMs;
    expect(spanDays).toBeGreaterThanOrEqual(7);
    expect(spanDays).toBeLessThanOrEqual(31);
  }, 120_000);
});
