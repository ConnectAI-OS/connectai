/* eslint-disable no-restricted-imports, no-restricted-syntax */
// Gateway smoke: validates that AI_GATEWAY_API_KEY reaches a live Vercel AI
// Gateway and that BOTH chokepoint model paths work end to end:
//   1. text  -> generateText against the catalog's default text slug
//              (anthropic/claude-sonnet-4-6).
//   2. embed -> embedMany against the catalog's prod embed slug
//              (openai/text-embedding-3-small), asserting the returned vector
//              is EXACTLY 1024 dims (COBRAIN_EMBEDDING_DIM, the pinned schema
//              dim). A 1536-dim result means the `dimensions` provider-option
//              did NOT apply, so ingest would fail closed in prod.
//
// Run:  AI_GATEWAY_API_KEY=... npx tsx scripts/dev/gateway-smoke.ts
//
// This deliberately bypasses the DB + budget gate: it exercises the gateway
// provider directly with the SAME slugs + providerOptions the production
// runners use (dispatch-llm.ts / embed.ts), so a green run proves the gateway
// wiring, the one-key auth, and the 1024-dim embedding contract.

import { generateText, embedMany } from "ai";
import { gatewayProvider } from "../../packages/inference/src/gateway.js";
import {
  DEFAULT_MODEL,
  PROD_EMBED_MODEL,
  COBRAIN_EMBEDDING_DIM,
} from "../../packages/inference/src/models.js";

async function main(): Promise<void> {
  if (!process.env["AI_GATEWAY_API_KEY"]) {
    throw new Error("set AI_GATEWAY_API_KEY before running the gateway smoke");
  }

  // 1. TEXT path (anthropic/* slug through the gateway).
  const text = await generateText({
    model: gatewayProvider(DEFAULT_MODEL.modelId),
    system: "You are a terse assistant.",
    messages: [{ role: "user", content: "Reply with exactly the word: PONG" }],
    maxOutputTokens: 16,
  });
  console.log(
    `[text]  model=${DEFAULT_MODEL.modelId} -> ${JSON.stringify(text.text)} (finish=${text.finishReason})`,
  );

  // 2. EMBED path (openai/* slug through the gateway, dimensions pinned).
  const embed = await embedMany({
    model: gatewayProvider.textEmbeddingModel(PROD_EMBED_MODEL.modelId),
    values: ["connectai gateway embedding smoke"],
    providerOptions: { openai: { dimensions: COBRAIN_EMBEDDING_DIM } },
  });
  const dim = embed.embeddings[0]?.length ?? 0;
  console.log(
    `[embed] model=${PROD_EMBED_MODEL.modelId} -> ${dim} dims (expected ${COBRAIN_EMBEDDING_DIM})`,
  );
  if (dim !== COBRAIN_EMBEDDING_DIM) {
    throw new Error(
      `EMBED DIM MISMATCH: got ${dim}, expected ${COBRAIN_EMBEDDING_DIM}. The ` +
        `dimensions provider-option did not apply; pick a gateway embedding slug ` +
        `that emits ${COBRAIN_EMBEDDING_DIM} dims or adjust the providerOptions key.`,
    );
  }

  console.log(
    `\ngateway smoke OK: text + ${COBRAIN_EMBEDDING_DIM}-dim embeddings both work through one AI_GATEWAY_API_KEY.`,
  );
}

main().catch((e: unknown) => {
  console.error("gateway smoke FAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
