// Demo-seed CLI: drive the AsterOps synthetic substrate through the REAL ingest pipeline into the
// self-host Postgres + Ollama. S1 wires the gmail connector; S2/S3 append the rest of the 10.
//
// RUN (self-host stack + Ollama up):
//   DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_BASE_URL=http://127.0.0.1:11434 \
//   npx tsx scripts/dev/demo-seed/run.ts
//
// Idempotent: re-running upserts the workspace/connections and the ingest sinks dedupe episodes by
// (workspaceId, provider, externalId), so counts stay stable. No em dashes (CLAUDE.md).
import { requireEnv } from "../load-env-local.js";
import { runDemoSeed, type DemoConnectorSeed } from "./framework.js";
import { buildRealEffects, DEMO_WORKSPACE_ID } from "./effects.js";
import { gmailSeed } from "./connectors/gmail.js";

// The connector seeds that compose the demo substrate. S1: gmail only.
const SEEDS: readonly DemoConnectorSeed[] = [gmailSeed];

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  // Default the brain to local Ollama unless the caller pinned a provider.
  if (!process.env["COBRAIN_INFERENCE_PROVIDER"]) {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  }

  const result = await runDemoSeed({
    workspaceId: DEMO_WORKSPACE_ID,
    seeds: SEEDS,
    effects: buildRealEffects(),
    onLog: (message) => console.log(`[demo-seed] ${message}`),
  });

  console.log("\n=== demo-seed summary ===");
  for (const c of result.perConnector) {
    console.log(`  ${c.connectorKey}: ${c.records} records -> ${c.episodes} episodes, ${c.chunks} chunks`);
  }

  const { prisma } = await import("@connectai/database");
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("[demo-seed] FAILED:", error);
  process.exitCode = 1;
});
