// Demo-seed CLI: drive the AsterOps synthetic substrate through the REAL ingest pipeline into the
// self-host Postgres + Ollama. S1 wires the gmail connector; S2/S3 append the rest of the 10.
//
// The mock provider HTTP server is started ONCE for the whole run and the per-provider base-URL
// override envs (GMAIL_API_URL, ...) are pointed at it before any connector reads, so the connectors
// (which read those envs via the canonical transport builders) all hit the mock. One server per run,
// not one per connector.
//
// RUN (self-host stack + Ollama up):
//   DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_BASE_URL=http://127.0.0.1:11434 \
//   npx tsx scripts/dev/demo-seed/run.ts
//
// Idempotent: re-running upserts the workspace/connections and the ingest sinks dedupe episodes by
// (workspaceId, provider, externalId), so counts stay stable. No em dashes (CLAUDE.md).
import { requireEnv } from "../load-env-local.js";
import { startMockServer, type MockServer } from "./mock-server.js";
import { runDemoSeed, type DemoConnectorSeed } from "./framework.js";
import { buildRealEffects, DEMO_WORKSPACE_ID } from "./effects.js";
import { gmailSeed } from "./connectors/gmail.js";

// The connector seeds that compose the demo substrate. S1: gmail only.
const SEEDS: readonly DemoConnectorSeed[] = [gmailSeed];

/** Point the per-provider base-URL override envs at the mock server. Returns a restore function. */
function pointConnectorsAtMock(server: MockServer): () => void {
  const overrides: Record<string, string> = {
    GMAIL_API_URL: `${server.baseUrl}/gmail/v1`,
    // S2/S3 append: GOOGLE_CALENDAR_API_URL, GRANOLA_API_URL, SLACK_API_URL, ...
  };
  const prev = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    prev.set(key, process.env[key]);
    process.env[key] = value;
  }
  return () => {
    for (const [key, value] of prev) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  // Default the brain to local Ollama unless the caller pinned a provider.
  if (!process.env["COBRAIN_INFERENCE_PROVIDER"]) {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  }

  const server = await startMockServer();
  const restoreEnv = pointConnectorsAtMock(server);
  try {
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
  } finally {
    restoreEnv();
    server.stop();
    const { prisma } = await import("@connectai/database");
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("[demo-seed] FAILED:", error);
  process.exitCode = 1;
});
