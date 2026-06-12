// Live proof for the floor rethink (LLM-as-arbiter), run against LIVE PROD DATA + the live gateway with
// the NEW code (absolute relevance floor removed). Verifies the three behavioral cases from the design:
//   1. BORDERLINE (Notion strategy): previously declined; now a CAVEATED best-effort (or honest decline
//      only if claude judges the evidence unrelated).
//   2. STRONG (status update): stays a CONFIDENT answer (no caveat).
//   3. OFF-TOPIC (sourdough recipe): still DECLINES (the model says INSUFFICIENT).
// Faithful to prod: api runs with only AI_GATEWAY_API_KEY (gateway, openai-3-small@1024, claude compose).
//   DATABASE_URL=<prod> AI_GATEWAY_API_KEY=<api-key> npx tsx scripts/dev/prove-floor-rethink.ts
import { prisma, runWithWorkspace } from "@connectai/database";
import { routeAndAnswer } from "../../apps/api/src/application/services/query/router.js";
import { registerQueryToolBodies } from "../../apps/api/src/application/services/query/tools/index.js";

registerQueryToolBodies();
const ASTEROPS = "cmq8qlumv0000qqfqfd6fex5q";
const ctx = { requestId: "req_floor", actor: { userId: "u", workspaceId: ASTEROPS }, now: new Date() } as unknown as Parameters<
  typeof routeAndAnswer
>[0];

const CASES = [
  { label: "BORDERLINE (Notion strategy)", q: "Summarize the latest Notion notes about AsterOps strategy or operations." },
  { label: "STRONG (status update)", q: "Give me a status update on my company" },
  { label: "OFF-TOPIC (sourdough)", q: "what is the recipe for sourdough bread" },
];

async function main() {
  for (const c of CASES) {
    const r = await runWithWorkspace(ASTEROPS, () => routeAndAnswer(ctx, c.q, {}));
    const d = (r.ok ? r.data : {}) as {
      declined?: boolean;
      reason?: string;
      caveat?: string;
      answer?: string;
      citations?: Array<{ breadcrumb?: unknown }>;
    };
    const cites = d.citations ?? [];
    console.log(`\n### ${c.label}\nQ: ${c.q}`);
    console.log(`  ok=${r.ok} declined=${d.declined} reason=${d.reason ?? ""} caveat=${d.caveat ? "YES" : "no"} citations=${cites.length}`);
    console.log(`  answer: ${(d.answer ?? "").slice(0, 360)}`);
    if (cites.length > 0) console.log(`  first breadcrumb: ${JSON.stringify(cites[0]?.breadcrumb)}`);
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
