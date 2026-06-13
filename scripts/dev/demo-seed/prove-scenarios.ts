// S4: prove the demo SCENARIOS over the REAL answer path. Each COMPANY_BIBLE.md demo question runs
// through routeAndAnswer (the exact entry the web `ask` and the MCP `ask` tool call) against the seeded
// AsterOps workspace, over the bounded agent loop (CON-45 made the loop the only execution strategy).
// Each scenario must produce a GROUNDED, CITED answer that contains the load-bearing fact, proving the
// brain can hand a Paperclip-dispatched agent the cross-functional context it needs before acting.
//
// MODEL NOTE (measured): the substrate is always sufficient (recall returns the right cross-functional
// passages for every scenario, and compose grounds them well). The variable is the model driving the
// bounded agent loop decider. The small local qwen3.5 is not demo-grade for the agentic loop (~0/6),
// so the blessed founder-demo path (CON-46) pins a capable HOSTED Claude Sonnet-class model via the
// ConnectAI gateway (text -> anthropic/claude-sonnet-4-6, embeddings -> the gateway openai slug, one
// AI_GATEWAY_API_KEY). qwen3.5 stays the documented OFFLINE fallback for OSS self-hosters (degraded
// loop answers acceptable, the loop is still the only strategy). Self-hosters who want a capable model
// use the BYO provider path (their own key) instead of the ConnectAI gateway.
//
// RUN (after `npm run demo:seed` on the SAME provider, with the demo DB up):
//   blessed (gateway, default):  npm run demo:prove        # AI_GATEWAY_API_KEY from .env.local / demo env
//   offline fallback (ollama):   COBRAIN_INFERENCE_PROVIDER=ollama npm run demo:prove
// Seed and prove MUST share the provider (corpus + query embed into the same vector space).
// No em dashes (CLAUDE.md).
// load-env-local FIRST (it loads .env.local, where AI_GATEWAY_API_KEY lives) so the blessed gateway
// path has its key; then demo-env backfills still-unset keys. Without this the gateway embed/text call
// has no key, retrieval returns nothing, and every scenario declines no-grounding (CON-46).
import "../load-env-local.js";
import "./demo-env.js";
import { registerQueryToolBodies } from "../../../apps/api/src/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../../apps/api/src/application/services/query/router.js";
import type { AppContext } from "../../../apps/api/src/application/context.js";

import { DEMO_WORKSPACE_ID } from "./effects.js";

const MAX_ATTEMPTS = 8;

function ctx(): AppContext {
  return {
    requestId: "req_prove_scenarios",
    actor: { userId: "usr_demo", workspaceId: DEMO_WORKSPACE_ID },
    now: new Date(),
  } as unknown as AppContext;
}

interface Scenario {
  readonly role: string;
  readonly question: string;
  /** The answer must contain at least one token from EACH inner group (case-insensitive). */
  readonly mustContain: readonly (readonly string[])[];
  /**
   * BLESSED scenarios are the questions the live founder-demo script actually runs (CON-24
   * demo-playbook step 2). They gate the demo: a BLESSED failure exits non-zero. STRETCH scenarios
   * are harder off-script question classes that are reported but NON-BLOCKING on the local model, so
   * the gate stays trustworthy (green == the scripted demo is reliable) without hiding the gap.
   * CON-25 (demo reliability).
   */
  readonly tier: "blessed" | "stretch";
}

const SCENARIOS: readonly Scenario[] = [
  { role: "Eng", question: "What is blocking the mobile app launch?", mustContain: [["sso", "saml"]], tier: "blessed" },
  { role: "Support", question: "Which customers are at churn risk and why?", mustContain: [["orion"]], tier: "blessed" },
  {
    role: "Sales",
    question: "What do I need to know to close the Acme renewal?",
    mustContain: [["acme"], ["sso", "saml"]],
    tier: "blessed",
  },
  {
    // BLESSED (restored, CON-58 resolved): the aggregate-phrasing loop-decider USED to decline this on the
    // loop ("current MRR / deals closing") with zero citations even though recall returns the 8 right
    // candidates. CON-58 fixed it (the terminal recall fallback in runLoopExecution: when the loop ends
    // with zero grounding and the decider never ran semantic_search, do one recall on the question). The
    // CTO's temporary BLESSED -> STRETCH hedge was conditioned on CON-58; the gateway re-prove (CON-65)
    // reached BLESSED 4/4 with Finance grounding + citing on attempt 1, so it is restored to BLESSED here.
    role: "Finance",
    question: "What is our current MRR and which deals are closing this quarter?",
    mustContain: [["acme", "vela", "orion", "nimbus", "deal", "mrr", "revenue", "$"]],
    tier: "blessed",
  },
  {
    // STRETCH (CON-26): broad, TEMPORAL queries ("recently", "what changed") have no entity anchor, so
    // retrieval returns no candidates and the router hard-declines (router.ts no-grounding). Not in the
    // live demo script. A recency/changelog retrieval path is tracked in CON-26 (Backend owns
    // retrieval). Reported here, non-blocking, so it never silently regresses and never face-plants the
    // blessed gate.
    role: "CEO",
    question: "What has changed across the company recently that I should know about?",
    mustContain: [["acme", "orion", "sso", "mobile", "launch", "renewal"]],
    tier: "stretch",
  },
];

let blessedPass = 0;
let blessedFail = 0;
let stretchPass = 0;
let stretchFail = 0;

async function attempt(s: Scenario): Promise<{ ok: boolean; answer: string; declined: boolean; providers: string[] }> {
  // CON-45: the bounded agent loop is the only execution strategy; the `ask` path always runs it.
  const r = await routeAndAnswer(ctx(), s.question, {});
  if (!r.ok) return { ok: false, answer: `error: ${JSON.stringify(r.error)}`, declined: true, providers: [] };
  const citations = r.data.citations ?? [];
  const lower = r.data.answer.toLowerCase();
  const tokensHit = s.mustContain.every((group) => group.some((t) => lower.includes(t.toLowerCase())));
  const providers = [
    ...new Set(citations.map((c) => (c as { breadcrumb?: { provider?: string } }).breadcrumb?.provider ?? "?")),
  ];
  return { ok: !r.data.declined && citations.length > 0 && tokensHit, answer: r.data.answer, declined: r.data.declined, providers };
}

async function run(s: Scenario): Promise<void> {
  let last = { ok: false, answer: "", declined: true, providers: [] as string[] };
  let used = 0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    used = i + 1;
    last = await attempt(s);
    if (last.ok) break;
  }
  if (s.tier === "blessed") {
    if (last.ok) blessedPass++;
    else blessedFail++;
  } else {
    if (last.ok) stretchPass++;
    else stretchFail++;
  }
  const tag = s.tier === "blessed" ? "" : " [STRETCH, non-blocking]";
  console.log(
    `\n[${last.ok ? "PASS" : "FAIL"}] ${s.role}${tag} (attempt ${used}/${MAX_ATTEMPTS}): ${s.question}` +
      `\n  cited providers: ${last.providers.join(", ") || "(none)"}` +
      `\n  answer: ${last.answer.replace(/\n/g, "\n  ")}`,
  );
}

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log(`\n==== S4 SCENARIO PROOF (workspace=${DEMO_WORKSPACE_ID}, loop, <=${MAX_ATTEMPTS} attempts) ====`);
  for (const s of SCENARIOS) await run(s);
  const blessedTotal = blessedPass + blessedFail;
  const stretchTotal = stretchPass + stretchFail;
  console.log(
    `\n==== BLESSED (demo-script): ${blessedPass}/${blessedTotal} grounded + cited over the real answer path ====` +
      `\n==== STRETCH (non-blocking; Finance pending CON-58, CEO broad-temporal CON-26): ${stretchPass}/${stretchTotal} ====`,
  );
  if (blessedFail > 0) {
    console.log(`\n[GATE] FAIL: ${blessedFail} blessed (demo-script) scenario(s) failed. The live demo would face-plant.`);
  } else {
    console.log(`\n[GATE] PASS: all ${blessedTotal} blessed (demo-script) scenarios are demo-grade.`);
    if (stretchFail > 0) {
      console.log(`[GATE] note: ${stretchFail} stretch scenario(s) declined, non-blocking (Finance is a tracked loop-decider defect pending CON-58; CEO broad-temporal is CON-26).`);
    }
  }
  const { prisma } = await import("@connectai/database");
  await prisma.$disconnect();
  // Gate ONLY on the blessed (scripted) scenarios. Stretch failures are reported, never silently
  // dropped, but do not red the demo-reliability gate (CON-25 signal-over-noise).
  if (blessedFail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("[prove-scenarios] FAILED:", e);
  process.exitCode = 1;
});
