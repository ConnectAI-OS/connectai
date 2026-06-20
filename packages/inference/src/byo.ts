// BYO (bring-your-own) hosted inference provider: the ONE provider-construction
// site for the SELF-HOST operator's OWN OpenAI-compatible endpoint (S3 /
// TASK-23, REQ-O4). The operator supplies their own base URL + API key (their
// own gateway account, or an OpenAI-compatible proxy: LiteLLM, vLLM, Azure
// OpenAI, a direct provider, ...). Used for BOTH text and embeddings.
//
// WHY THIS EXISTS (ADR-4): in self-host deployment mode ConnectAI's billed
// Vercel gateway is structurally forbidden (gateway.ts fail-closed guard). The
// only hosted path that can exist is the operator's own, so "ours vs theirs"
// becomes structural, not a string check: our gateway throws, and the BYO
// provider is built from the OPERATOR's credentials only. The runners route
// here exactly the way they route to the gateway provider (same call shape).
//
// KEY SOURCING (design decision): packages/inference has no @connectai/vault
// dependency and never has (AI_GATEWAY_API_KEY is read from the process env by
// the gateway SDK). BYO follows the same convention: BYO_INFERENCE_API_KEY is
// read from env here, by the openai-compatible SDK at provider construction.
// The durable secret store remains the vault at the bootstrap/API layer (the
// self-host wizard persists operator config to the vault and materializes it
// into the process env this package reads), exactly as AI_GATEWAY_API_KEY is
// supplied today. This keeps inference a pure, vault-free chokepoint.
//
// IMPORTANT: this file is the ONLY legal importer of `@ai-sdk/openai-compatible`.
// The no-restricted-imports rule in the repo-root eslint.config.mjs enforces
// this (CI failure), mirroring gateway.ts's confinement of @ai-sdk/gateway.

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

/** Env: the operator's OpenAI-compatible base URL (e.g. https://litellm.internal/v1). */
export const BYO_INFERENCE_BASE_URL_ENV = "BYO_INFERENCE_BASE_URL";
/** Env: the operator's API key for that endpoint. Read by the SDK at construction. */
export const BYO_INFERENCE_API_KEY_ENV = "BYO_INFERENCE_API_KEY";

/**
 * Thrown when a BYO provider is selected but its required configuration is
 * missing. Fail-closed: we never silently fall through to anything
 * ConnectAI-billed; an under-configured BYO is a loud config error.
 */
export class ByoInferenceMisconfiguredError extends Error {
  constructor(detail: string) {
    super(
      `BYO hosted inference is selected (COBRAIN_INFERENCE_PROVIDER=byo) but is ` +
        `misconfigured: ${detail}. Set ${BYO_INFERENCE_BASE_URL_ENV} (the operator's ` +
        `OpenAI-compatible base URL) and ${BYO_INFERENCE_API_KEY_ENV} (the operator's key).`,
    );
    this.name = "ByoInferenceMisconfiguredError";
  }
}

type RawByoProvider = ReturnType<typeof createOpenAICompatible>;

/**
 * Build the operator's OpenAI-compatible provider from env. baseURL is
 * required (no default: there is no sensible default for "the operator's own
 * endpoint"). apiKey is forwarded to the SDK, which sets the
 * `Authorization: Bearer <key>` header. The provider value is the construction
 * surface a test seam spies on, so AC-5 can assert the OPERATOR baseURL (not
 * ai-gateway.vercel.sh) is what gets built.
 */
/**
 * True when a baseURL host is a loopback address (localhost / 127.0.0.1 / ::1).
 * A plaintext (http) endpoint is only tolerated for loopback, where traffic
 * never leaves the host; any other plaintext endpoint is rejected so a typo'd
 * cleartext URL can never send prompts (which may carry governed raw content)
 * over the wire unencrypted.
 */
function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "[::1]" ||
    h === "::1" ||
    h.endsWith(".localhost")
  );
}

const defaultRawByoFactory = (): RawByoProvider => {
  const baseURL = (process.env[BYO_INFERENCE_BASE_URL_ENV] ?? "").trim();
  if (baseURL === "") {
    throw new ByoInferenceMisconfiguredError(`${BYO_INFERENCE_BASE_URL_ENV} is empty`);
  }
  // ENFORCE https (encrypt in transit). Prompts to the BYO endpoint may carry
  // governed raw content, so a non-https endpoint would send them cleartext. We
  // allow http ONLY for a loopback host (localhost / 127.0.0.1 / ::1), where the
  // traffic never leaves the box. Any other non-https URL is a misconfiguration.
  let parsed: URL;
  try {
    parsed = new URL(baseURL);
  } catch {
    throw new ByoInferenceMisconfiguredError(
      `${BYO_INFERENCE_BASE_URL_ENV} is not a valid URL (got ${JSON.stringify(baseURL)})`,
    );
  }
  if (parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
    throw new ByoInferenceMisconfiguredError(
      `${BYO_INFERENCE_BASE_URL_ENV} must use https (got ${JSON.stringify(parsed.protocol)}); ` +
        `prompts may carry governed raw content and must not be sent cleartext. ` +
        `Plaintext http is allowed only for a localhost / 127.0.0.1 endpoint.`,
    );
  }
  // REQUIRE a non-empty API key (mirrors the baseURL check). An empty / unset key
  // is a loud config error, never a silent unauthenticated call.
  const apiKey = (process.env[BYO_INFERENCE_API_KEY_ENV] ?? "").trim();
  if (apiKey === "") {
    throw new ByoInferenceMisconfiguredError(`${BYO_INFERENCE_API_KEY_ENV} is empty`);
  }
  return createOpenAICompatible({
    name: "byo",
    baseURL,
    apiKey,
  });
};

let _rawByoFactory: () => RawByoProvider = defaultRawByoFactory;
let _rawByoProvider: RawByoProvider | null = null;

function rawByoProvider(): RawByoProvider {
  if (_rawByoProvider === null) {
    _rawByoProvider = _rawByoFactory();
  }
  return _rawByoProvider;
}

function isNonProd(): boolean {
  const nodeEnv = process.env["NODE_ENV"];
  return nodeEnv === "development" || nodeEnv === "test";
}

/**
 * Test seam: substitute the raw-BYO factory so a chokepoint test can spy that
 * the provider is constructed with the OPERATOR's baseURL + key (and never the
 * Vercel gateway). Pass null to restore the default factory and clear the
 * cached provider. Throws under production.
 */
export function __setRawByoFactoryForTests(
  factory: (() => RawByoProvider) | null,
): void {
  if (!isNonProd()) {
    throw new Error("__setRawByoFactoryForTests must not be called in production");
  }
  _rawByoFactory = factory ?? defaultRawByoFactory;
  _rawByoProvider = null;
}

/**
 * Drop the cached BYO provider so the NEXT call rebuilds it from the current
 * process env. The self-host setup wizard calls this after it materializes a
 * changed operator inference config into the env (new base URL / API key), so a
 * runtime reconfiguration takes effect without a process restart. Unlike the
 * test seam above, this is production-safe (it only clears the cache; it never
 * swaps the factory) and so carries no NODE_ENV guard.
 */
export function resetByoProviderCacheForConfigChange(): void {
  _rawByoProvider = null;
}

/**
 * The BYO provider the runners import. Same call shape as the gateway
 * provider: `byoProvider(slug)` builds a text model;
 * `byoProvider.textEmbeddingModel(slug)` builds an embedding model. No
 * deployment-mode guard is needed here: BYO is, by construction, the
 * operator's OWN endpoint (it carries no ConnectAI credential), so it is an
 * allowed self-host path. The structural guarantee is that the FORBIDDEN path
 * (the billed gateway) throws in gateway.ts.
 */
export const byoProvider = Object.assign(
  (modelId: string) => rawByoProvider()(modelId),
  {
    textEmbeddingModel: (modelId: string) =>
      rawByoProvider().textEmbeddingModel(modelId),
  },
);
