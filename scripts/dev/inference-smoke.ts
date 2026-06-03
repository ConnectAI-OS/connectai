// inference-smoke: prove the F3 chokepoint (@connectai/inference's
// dispatchLLMCall) reaches the configured provider and returns a real
// completion. Designed for the local Ollama path:
//
//   COBRAIN_INFERENCE_PROVIDER=ollama \
//   OLLAMA_BASE_URL=http://localhost:11434 \
//   OLLAMA_MODEL=qwen3.5:latest \
//   npx tsx scripts/dev/inference-smoke.ts
//
// It sends a tiny prompt, prints the AppResult (the model's finalText +
// finishReason), and exits non-zero on any error.
//
// The chokepoint's budget gate reads a Workspace row from Postgres. To keep
// this smoke standalone (no DB / no seed required), we stub the singleton
// prisma client's `workspace.findFirst` to a no-limit workspace BEFORE the
// dispatch runs. We touch ONLY the budget read; the real provider runner
// (ollamaRunner -> fetch) still executes, so this is a genuine end-to-end
// proof of provider connectivity through the real chokepoint.
//
// No em dashes (CLAUDE.md).

import { prisma } from "@connectai/database";
import { dispatchLLMCall } from "@connectai/inference";

// Stub the budget read to a no-limit workspace so the smoke needs no DB.
// Workspace is a non-tenant model, so this findFirst is exempt from the
// tenancy backstop and is safe to call outside an ALS context.
(prisma.workspace as { findFirst: unknown }).findFirst = async () => ({
  tokenBudget: null,
  dailySynthesisBudget: null,
});

async function main(): Promise<void> {
  const provider = process.env["COBRAIN_INFERENCE_PROVIDER"] ?? "anthropic";
  const baseUrl = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
  const model = process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest";

  console.log(`[inference-smoke] provider=${provider}`);
  if (provider === "ollama") {
    console.log(`[inference-smoke] ollama=${baseUrl} model=${model}`);
  }

  const result = await dispatchLLMCall({
    workspaceId: "smoke_ws",
    system: "You are a terse assistant.",
    messages: [{ role: "user", content: "Reply with exactly the word: PONG" }],
    // Reasoning models (qwen3.5) spend tokens on a thinking phase before
    // the answer; give the call enough budget to reach the final content.
    maxTokens: 512,
  });

  if (!result.ok) {
    console.error("[inference-smoke] FAILED");
    console.error(JSON.stringify(result.error, null, 2));
    process.exit(1);
  }

  console.log("[inference-smoke] OK");
  console.log(
    JSON.stringify(
      {
        finalText: result.data.finalText,
        finishReason: result.data.finishReason,
        contractOk: result.data.contractOk,
        contractRetries: result.data.contractRetries,
      },
      null,
      2,
    ),
  );
  console.log("\n--- model output -------------------------------------------");
  console.log(result.data.finalText);
  console.log("------------------------------------------------------------");
}

main().catch((e: unknown) => {
  console.error("[inference-smoke] threw:", e instanceof Error ? e.stack : e);
  process.exit(1);
});
