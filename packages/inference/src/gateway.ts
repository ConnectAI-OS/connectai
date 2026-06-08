// Vercel AI Gateway provider: the ONE provider-construction site for the
// connectai inference chokepoints. Both runners route their production calls
// through this single configured provider:
//   - dispatch-llm.ts (text) -> gatewayProvider(modelSlug) + generateText
//   - embed.ts (embeddings)  -> gatewayProvider.textEmbeddingModel(slug) + embedMany
//
// PROVIDER CHOICE (F3 decision, revised): connectai routes through the Vercel
// AI Gateway (the same path predecessor's agent-runtime uses), NOT direct provider
// SDKs. Rationale: ONE credential (AI_GATEWAY_API_KEY) covers every model the
// brain needs across providers (Anthropic for text, OpenAI for embeddings),
// model swaps are a slug change with no new dependency, and the funds circuit
// has a single 402 surface to detect. Anthropic has no embeddings model, so a
// direct-Anthropic posture could not cover the embed path with one key anyway.
//
// IMPORTANT: this file is the ONLY legal importer of `@ai-sdk/gateway`. The
// no-restricted-imports rule in the repo-root eslint.config.mjs enforces this
// (CI failure, not a code-review finding). The `ai` call helpers (generateText
// / embedMany) are likewise restricted to the two chokepoint runners.

import { createGatewayProvider, GatewayError } from "@ai-sdk/gateway";

// Pin the v4 endpoint. The @ai-sdk/gateway v3.x package default base URL is
// `/v3/ai`, but the gateway has rolled forward to `/v4/ai` as the canonical
// endpoint; createGatewayProvider lets us pin it while staying on stable v3 of
// the package (mirrors predecessor's dispatch/llm.ts). Override via
// AI_GATEWAY_BASE_URL. The provider resolves AI_GATEWAY_API_KEY from the
// environment internally, so no key is passed here.
export const gatewayProvider = createGatewayProvider({
  baseURL:
    process.env["AI_GATEWAY_BASE_URL"] ?? "https://ai-gateway.vercel.sh/v4/ai",
});

// Re-export so the overload/funds circuit (circuit.ts) can narrow to gateway
// errors without itself importing @ai-sdk/gateway (chokepoint cleanliness).
export { GatewayError };
