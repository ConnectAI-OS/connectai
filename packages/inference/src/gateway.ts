// Vercel AI Gateway provider: the ONE provider-construction site for the
// connectai CLOUD inference chokepoints. Both runners route their production
// (cloud) calls through this single configured provider:
//   - dispatch-llm.ts (text) -> gatewayProvider(modelSlug) + generateText
//   - embed.ts (embeddings)  -> gatewayProvider.textEmbeddingModel(slug) + embedMany
//
// PROVIDER CHOICE (F3 decision, revised): connectai routes through the Vercel
// AI Gateway (the same path Stafr's agent-runtime uses), NOT direct provider
// SDKs. Rationale: ONE credential (AI_GATEWAY_API_KEY) covers every model the
// brain needs across providers (Anthropic for text, OpenAI for embeddings),
// model swaps are a slug change with no new dependency, and the funds circuit
// has a single 402 surface to detect. Anthropic has no embeddings model, so a
// direct-Anthropic posture could not cover the embed path with one key anyway.
//
// SELF-HOST FAIL-CLOSED GUARD (S3 / TASK-5, ADR-4, the Critical):
//   In SELF-HOST deployment mode (resolveDeploymentMode() === "selfhost") this
//   gateway is the ConnectAI-BILLED path and MUST be structurally unreachable
//   (REQ-E5/O3/O4/W4, AC-5: an operator's data must never reach our inference).
//   The exported `gatewayProvider` is therefore a GUARDED wrapper: any attempt
//   to build a model from it (the call form for text, .textEmbeddingModel for
//   embeddings) first asserts the deployment mode and THROWS
//   SelfHostGatewayForbiddenError before the real Vercel provider is ever
//   invoked. The guard sits HERE, at the single point the provider is actually
//   used, NOT in the model resolvers (resolver-level guarding is fail-OPEN: a
//   typo or model override falls through to the gateway, security finding F4).
//   Both runners call through this one object, so neither can bypass the guard
//   via a model override. In CLOUD mode the assert is a no-op and the gateway
//   behaves exactly as before.
//
// IMPORTANT: this file is the ONLY legal importer of `@ai-sdk/gateway`. The
// no-restricted-imports rule in the repo-root eslint.config.mjs enforces this
// (CI failure, not a code-review finding). The `ai` call helpers (generateText
// / embedMany) are likewise restricted to the two chokepoint runners; the BYO
// SDK (@ai-sdk/openai-compatible) is confined to byo.ts.

import { createGatewayProvider, GatewayError } from "@ai-sdk/gateway";
import {
  assertSelfHostGatewayAllowed,
  SelfHostGatewayForbiddenError,
} from "./deployment.js";

// Re-export the fail-closed error + assertion (defined in deployment.ts so the
// model resolvers can fail closed WITHOUT importing this gateway-SDK module).
export { SelfHostGatewayForbiddenError };

/**
 * Fail-closed assertion run at every gateway-provider invocation. Throws
 * SelfHostGatewayForbiddenError in self-host mode; no-op in cloud mode.
 * Delegates to the shared deployment-layer assertion.
 */
export function assertGatewayAllowed(): void {
  assertSelfHostGatewayAllowed();
}

// The real (unguarded) Vercel gateway provider. Built lazily so that in
// self-host mode (where AI_GATEWAY_API_KEY is intentionally absent) the
// factory is never run: the guard throws before we get here. The factory is a
// test seam (__setRawGatewayFactoryForTests) so a chokepoint test can SPY that
// the real provider is NEVER constructed in self-host mode.
//
// Pin the v4 endpoint. The @ai-sdk/gateway v3.x package default base URL is
// `/v3/ai`, but the gateway has rolled forward to `/v4/ai` as the canonical
// endpoint; createGatewayProvider lets us pin it while staying on stable v3 of
// the package (mirrors Stafr's dispatch/llm.ts). Override via
// AI_GATEWAY_BASE_URL. The provider resolves AI_GATEWAY_API_KEY from the
// environment internally, so no key is passed here.
type RawGatewayProvider = ReturnType<typeof createGatewayProvider>;

const defaultRawGatewayFactory = (): RawGatewayProvider =>
  createGatewayProvider({
    baseURL:
      process.env["AI_GATEWAY_BASE_URL"] ?? "https://ai-gateway.vercel.sh/v4/ai",
  });

let _rawGatewayFactory: () => RawGatewayProvider = defaultRawGatewayFactory;
let _rawGatewayProvider: RawGatewayProvider | null = null;

function rawGatewayProvider(): RawGatewayProvider {
  if (_rawGatewayProvider === null) {
    _rawGatewayProvider = _rawGatewayFactory();
  }
  return _rawGatewayProvider;
}

function isNonProd(): boolean {
  const nodeEnv = process.env["NODE_ENV"];
  return nodeEnv === "development" || nodeEnv === "test";
}

/**
 * Test seam: substitute the raw-gateway factory so a chokepoint test can spy
 * whether the real Vercel provider is constructed (it must NOT be in self-host
 * mode). Pass null to restore the default factory and clear the cached
 * provider. Throws under production so it cannot be hit from a real boot path.
 */
export function __setRawGatewayFactoryForTests(
  factory: (() => RawGatewayProvider) | null,
): void {
  if (!isNonProd()) {
    throw new Error("__setRawGatewayFactoryForTests must not be called in production");
  }
  _rawGatewayFactory = factory ?? defaultRawGatewayFactory;
  _rawGatewayProvider = null;
}

/**
 * The GUARDED gateway provider the runners import. Same call shape as the raw
 * Vercel provider: `gatewayProvider(slug)` builds a text model;
 * `gatewayProvider.textEmbeddingModel(slug)` builds an embedding model. Each
 * entry point runs assertGatewayAllowed() FIRST, so in self-host mode it throws
 * SelfHostGatewayForbiddenError before the real provider is ever touched.
 */
export const gatewayProvider = Object.assign(
  (modelId: string) => {
    assertGatewayAllowed();
    return rawGatewayProvider()(modelId);
  },
  {
    textEmbeddingModel: (modelId: string) => {
      assertGatewayAllowed();
      return rawGatewayProvider().textEmbeddingModel(modelId);
    },
  },
);

// Re-export so the overload/funds circuit (circuit.ts) can narrow to gateway
// errors without itself importing @ai-sdk/gateway (chokepoint cleanliness).
export { GatewayError };
