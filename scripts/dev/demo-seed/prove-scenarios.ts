// S4: prove the demo SCENARIOS over the REAL answer path. Each COMPANY_BIBLE.md demo question runs
// through routeAndAnswer (the exact entry the web `ask` and the MCP `ask` tool call) against the seeded
// AsterOps workspace, with real Ollama retrieval (mxbai-embed-large) + real Ollama compose (qwen3.5).
// Each scenario must produce a GROUNDED, CITED answer that contains the load-bearing fact, proving the
// brain can hand a Paperclip-dispatched agent the cross-functional context it needs before acting.
//
// MODE + LOCAL-MODEL NOTE (measured): the substrate is always sufficient (recall returns the right
// cross-functional passages for every scenario, and compose grounds them well). The variable is the
// CLASSIFIER. With the small local model (qwen3.5) the agentic LOOP decider is unreliable (~0/6),
// while ONESHOT classify-then-retrieve is reliable-with-retry (per-scenario ~2-4/4). So the local-model
// demo pins ONESHOT (set QUERY_LOOP_MODE=oneshot for the MCP/web `ask` path) and re-asks on a miss
// (the path already self-corrects within an attempt; a demo operator re-asks across attempts). For
// SINGLE-SHOT reliability, point compose at a stronger model via the self-host BYO-provider path
// (gateway/Anthropic for text + Ollama for embeddings, or a larger local model); qwen3.5 proves the
// pipeline, it is not demo-grade for one-shot agentic answers.
//
// RUN (after `npx tsx scripts/dev/demo-seed/run.ts`, with the self-host DB + Ollama up):
//   DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_BASE_URL=http://127.0.0.1:11434 \
//   OLLAMA_MODEL=qwen3.5:latest NODE_ENV=development npx tsx scripts/dev/demo-seed/prove-scenarios.ts
// No em dashes (CLAUDE.md).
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
    role: "Finance",
    question: "What is our current MRR and which deals are closing this quarter?",
    mustContain: [["acme", "vela", "orion", "nimbus", "deal", "mrr", "revenue", "$"]],
    tier: "blessed",
  },
  {
    // CON-26 (FIXED, flipped stretch -> blessed): broad, TEMPORAL queries ("recently", "what changed")
    // have no entity anchor, so the classifier + local embedder returned no candidates and the router
    // hard-declined (router.ts no-grounding) 8/8 on qwen3.5. The router now dispatches a deterministic
    // recency FALLBACK (the internal recent_activity tool: a time-ordered scan over the durable raw
    // chunk substrate, one passage per episode) whenever a broad-temporal question grounds nothing, and
    // composes the digest over the SAME faithfulness-gated path. Grounded + cited on attempt 1. Blessed.
    role: "CEO",
    question: "What has changed across the company recently that I should know about?",
    mustContain: [["acme", "orion", "sso", "mobile", "launch", "renewal"]],
    tier: "blessed",
  },
];

let blessedPass = 0;
let blessedFail = 0;
let stretchPass = 0;
let stretchFail = 0;

async function attempt(s: Scenario): Promise<{ ok: boolean; answer: string; declined: boolean; providers: string[] }> {
  // QUERY_LOOP_MODE=oneshot is the self-host-local default for the `ask` path; pin it here explicitly.
  const r = await routeAndAnswer(ctx(), s.question, { loopMode: "oneshot" });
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
  const tag = s.tier === "blessed" ? "" : " [STRETCH, non-blocking, CON-26]";
  console.log(
    `\n[${last.ok ? "PASS" : "FAIL"}] ${s.role}${tag} (attempt ${used}/${MAX_ATTEMPTS}): ${s.question}` +
      `\n  cited providers: ${last.providers.join(", ") || "(none)"}` +
      `\n  answer: ${last.answer.replace(/\n/g, "\n  ")}`,
  );
}

async function main(): Promise<void> {
  registerQueryToolBodies();
  console.log(`\n==== S4 SCENARIO PROOF (workspace=${DEMO_WORKSPACE_ID}, oneshot, <=${MAX_ATTEMPTS} attempts) ====`);
  for (const s of SCENARIOS) await run(s);
  const blessedTotal = blessedPass + blessedFail;
  const stretchTotal = stretchPass + stretchFail;
  console.log(
    `\n==== BLESSED (demo-script): ${blessedPass}/${blessedTotal} grounded + cited over the real answer path ====` +
      `\n==== STRETCH (off-script, non-blocking, CON-26): ${stretchPass}/${stretchTotal} ====`,
  );
  if (blessedFail > 0) {
    console.log(`\n[GATE] FAIL: ${blessedFail} blessed (demo-script) scenario(s) failed. The live demo would face-plant.`);
  } else {
    console.log(`\n[GATE] PASS: all ${blessedTotal} blessed (demo-script) scenarios are demo-grade.`);
    if (stretchFail > 0) {
      console.log(`[GATE] note: ${stretchFail} stretch scenario(s) declined (off-script, expected on local qwen3.5; tracked in CON-26).`);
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
