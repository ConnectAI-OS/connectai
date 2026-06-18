// @connectai/inference public barrel.
//
// The ONLY legal entry point for model calls in connectai is dispatchLLMCall
// (re-exported here). The repo-root eslint no-restricted-imports rule
// confines the gateway SDK (@ai-sdk/gateway) to gateway.ts and the AI SDK
// call helpers (`ai`) to the dispatch-llm.ts / embed.ts runners.
//
// This barrel deliberately does NOT export the test-only seams
// (__setRunnerForTests, __setLlmHardTimeoutForTests,
// __resetMockSeedCacheForTests, __resetOverloadCircuitForTests,
// __setEmbedRunnerForTests, __setEmbedHardTimeoutForTests) or the
// internal mock-seed loader. Tests import those from the source modules
// directly.

// Model catalog (text + embedding).
export * from "./models.js";

// Deployment mode + the self-host fail-closed guard (S3 / TASK-5). The
// SelfHostGatewayForbiddenError is the typed error any caller can detect when a
// hosted-ConnectAI inference path is refused in self-host mode.
export {
  resolveDeploymentMode,
  isSelfHost,
  resolveInferenceMode,
  assertSelfHostGatewayAllowed,
  assertDeploymentInferenceCoherent,
  SelfHostGatewayForbiddenError,
  COBRAIN_DEPLOYMENT_MODE_ENV,
  COBRAIN_INFERENCE_PROVIDER_ENV,
  type DeploymentMode,
  type InferenceMode,
} from "./deployment.js";

// BYO provider config surface (S3 / TASK-23): the env-var names + the
// misconfiguration error. The provider construction itself stays confined to
// byo.ts (the chokepoint); only these non-SDK config facts are public.
export {
  BYO_INFERENCE_BASE_URL_ENV,
  BYO_INFERENCE_API_KEY_ENV,
  readByoProviderOptionsFromEnv,
  isLocalOnlyHost,
  resetByoProviderCacheForConfigChange,
  ByoInferenceMisconfiguredError,
} from "./byo.js";

// The chokepoint + its public types and error codes.
export {
  dispatchLLMCall,
  OUTPUT_CONTRACT_MAX_RETRIES,
  LLM_HARD_TIMEOUT_MS,
  DEFAULT_MAX_TOKENS,
  ERROR_LLM_INFERENCE,
  ERROR_OUTPUT_CONTRACT,
  ERROR_OUTPUT_CONTRACT_VALIDATOR_THREW,
  ERROR_LLM_HARD_TIMEOUT,
  ERROR_LLM_PROVIDER_OVERLOAD,
  ERROR_LLM_PROVIDER_UNREACHABLE,
  ERROR_SELF_HOST_GATEWAY_FORBIDDEN,
  ERROR_BYO_MISCONFIGURED,
  OLLAMA_BASE_URL_DEFAULT,
  COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE,
  type LLMMessage,
  type LLMDispatchInput,
  type LLMDispatchOutput,
} from "./dispatch-llm.js";

// The embedding chokepoint + its public types and error codes. embed() is the
// ONE legal entry point for embedding calls (sibling of dispatchLLMCall). Test
// seams (__setEmbedRunnerForTests, __setEmbedHardTimeoutForTests) are NOT
// exported here; tests import them from ./embed.js directly.
export {
  embed,
  embedRaw,
  ERROR_EMBEDDING_INFERENCE,
  ERROR_EMBEDDING_CONTEXT_OVERFLOW,
  ERROR_EMBEDDING_DIMENSION_MISMATCH,
  ERROR_EMBEDDING_INPUT_REJECTED,
  isEmbeddingContextOverflowMessage,
  type EmbedInput,
  type EmbedOutput,
} from "./embed.js";

// GOVERNED-RAW live-write feature flag (fail-closed). The live loop gates the embedRaw effect on
// this; absent / unset means OFF (no durable raw write). Shared from the inference barrel so the loop
// composition root and the api ingest path import the SAME flag helper.
export { governedRawEnabled } from "./governed-raw-flag.js";

// Structured result type.
export { ok, err, type AppResult, type AppError } from "./result.js";

// Budget gate (unit-testable in isolation, also re-exported for consumers
// that want to pre-check before assembling a call).
export {
  checkWorkspaceBudget,
  BUDGET_ERROR_CODE,
  type BudgetKind,
  type CheckWorkspaceBudgetOptions,
} from "./budget.js";

// Audit hook types (so F7 can type its ledger adapter against them).
export type {
  OnCallHook,
  OnCallFinalizedHook,
  AuditCallContext,
  AuditCallFinalizedContext,
} from "./audit.js";
