// Demo-seed CLI: drive the AsterOps synthetic substrate through the REAL ingest pipeline into the
// self-host Postgres + Ollama. Each connector seed wires the genuine connector + transport against a
// synthetic in-process fetch (no HTTP server), so the data lands exactly as a customer's would.
//
// RUN (self-host stack + Ollama up):
//   DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
//   COBRAIN_INFERENCE_PROVIDER=ollama OLLAMA_BASE_URL=http://127.0.0.1:11434 \
//   npx tsx scripts/dev/demo-seed/run.ts
//
// Idempotent: re-running upserts the workspace/connections and the ingest sinks dedupe episodes by
// (workspaceId, provider, externalId), so counts stay stable. No em dashes (CLAUDE.md).
// load-env-local first (it loads .env.local on import), THEN demo-env backfills only still-unset keys,
// so precedence is real-env > .env.local > demo defaults. Both run before effects.js imports prisma.
import { requireEnv } from "../load-env-local.js";
import "./demo-env.js";
import { runDemoSeed, type DemoConnectorSeed } from "./framework.js";
import { buildRealEffects, resetWorkspaceBrain, DEMO_WORKSPACE_ID } from "./effects.js";
import { gmailSeed } from "./connectors/gmail.js";
import { calendarSeed } from "./connectors/calendar.js";
import { slackSeed } from "./connectors/slack.js";
import { granolaSeed } from "./connectors/granola.js";
import { notionSeed } from "./connectors/notion.js";
import { linearSeed } from "./connectors/linear.js";
import { githubSeed } from "./connectors/github.js";
import { stripeSeed } from "./connectors/stripe.js";
import { hubspotSeed } from "./connectors/hubspot.js";
import { intercomSeed } from "./connectors/intercom.js";

// The connector seeds that compose the demo substrate. S2: comms + docs; S3: eng + gtm + support.
const SEEDS: readonly DemoConnectorSeed[] = [
  gmailSeed,
  calendarSeed,
  slackSeed,
  granolaSeed,
  notionSeed,
  linearSeed,
  githubSeed,
  stripeSeed,
  hubspotSeed,
  intercomSeed,
];

async function main(): Promise<void> {
  requireEnv("DATABASE_URL");
  // Inference posture (CON-46): the blessed demo path is the hosted gateway (Claude Sonnet-class for
  // text, gateway openai for embeddings) under one AI_GATEWAY_API_KEY. Leaving COBRAIN_INFERENCE_PROVIDER
  // UNSET selects it. The offline fallback is explicit: COBRAIN_INFERENCE_PROVIDER=ollama. We do NOT
  // silently default to ollama any more, so `npm run demo:seed` seeds into the SAME vector space the
  // blessed `demo:prove` queries against (mixing providers across seed/prove breaks retrieval).
  const provider = process.env["COBRAIN_INFERENCE_PROVIDER"];
  if (provider !== "ollama" && provider !== "byo" && !process.env["AI_GATEWAY_API_KEY"]) {
    throw new Error(
      "demo:seed wants the hosted gateway (blessed demo path) but AI_GATEWAY_API_KEY is unset. " +
        "Set it (demo env only, never committed; .env.local is auto-loaded), or run the offline " +
        "fallback with COBRAIN_INFERENCE_PROVIDER=ollama npm run demo:seed.",
    );
  }

  try {
    // Reset by default so every re-seed yields the SAME clean, deterministic substrate (re-running
    // accumulates nothing). `--no-reset` appends to whatever is already there.
    if (!process.argv.includes("--no-reset")) {
      await resetWorkspaceBrain(DEMO_WORKSPACE_ID);
      console.log("[demo-seed] reset demo workspace brain");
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
  } finally {
    const { prisma } = await import("@connectai/database");
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("[demo-seed] FAILED:", error);
  process.exitCode = 1;
});
