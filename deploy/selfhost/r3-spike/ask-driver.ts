// CON-128 R3 spike: a REAL grounded `ask` over a seeded brain, with the answer
// COMPOSED by Claude (via the claude -p bridge) and the query EMBEDDED by Ollama
// (mxbai-embed-large) -- both through the BYO loopback seam (exit criterion 6).
//
// Mounted at /app/scripts/r3spike so the ../../apps/api relative imports resolve
// exactly as scripts/dev/* do. Run inside the r3-loopback netns with
// COBRAIN_INFERENCE_PROVIDER=byo. Throwaway-grade.
import { prisma, runWithWorkspace } from "@connectai/database";
import { registerQueryToolBodies } from "../../apps/api/dist/application/services/query/tools/index.js";
import { routeAndAnswer } from "../../apps/api/dist/application/services/query/router.js";
import type { AppContext } from "../../apps/api/dist/application/context.js";

const WS = process.env["SPIKE_WS"] ?? "wsp_con80_qa_verify";
const Q = process.env["SPIKE_Q"] ?? "What is CON-78?";

async function main(): Promise<void> {
  registerQueryToolBodies();
  const ctx = {
    requestId: "req_r3spike",
    actor: { userId: "usr_r3spike", workspaceId: WS },
    now: new Date(),
  } as unknown as AppContext;

  const episodes = await runWithWorkspace(WS, () =>
    prisma.episode.count({ where: { workspaceId: WS } }),
  );
  console.log(`[ask] workspace=${WS} episodes=${episodes} provider=${process.env["COBRAIN_INFERENCE_PROVIDER"]}`);
  console.log(`[ask] Q: ${Q}`);

  const r = await routeAndAnswer(ctx, Q, {});
  if (!r.ok) {
    console.log(`[ask] FAILED: ${JSON.stringify(r.error)}`);
    process.exit(1);
  }
  const d = r.data as Record<string, unknown>;
  const answer = String(d["answer"] ?? d["text"] ?? d["message"] ?? "");
  const citations = Array.isArray(d["citations"]) ? (d["citations"] as unknown[]) : [];
  const declined = d["declined"] === true;
  const caveat = typeof d["caveat"] === "string" ? (d["caveat"] as string) : "";
  console.log(`[ask] declined=${declined} citations=${citations.length} caveat=${caveat ? "yes" : "no"}`);
  console.log(`[ask] ANSWER: ${answer.replace(/\s+/g, " ").slice(0, 500)}`);
  if (citations.length) {
    const first = citations[0] as Record<string, unknown>;
    console.log(`[ask] first citation: ${JSON.stringify(first).slice(0, 200)}`);
  }
  console.log("[ask] done");
}

main().catch((e) => {
  console.error("[ask] FATAL", e);
  process.exit(1);
});
