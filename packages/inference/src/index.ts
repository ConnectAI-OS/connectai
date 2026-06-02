// @cobrain/inference public barrel.
//
// The ONLY legal entry point for model calls in cobrain is dispatchLLMCall
// (re-exported here). The repo-root eslint no-restricted-imports rule
// blocks importing the model SDK (@anthropic-ai/sdk) anywhere except
// packages/inference/src/dispatch-llm.ts.
//
// This barrel deliberately does NOT export the test-only seams
// (__setRunnerForTests, __setLlmHardTimeoutForTests,
// __resetMockSeedCacheForTests, __resetOverloadCircuitForTests) or the
// internal mock-seed loader. Tests import those from the source modules
// directly.

// Model catalog.
export * from "./models.js";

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
  OLLAMA_BASE_URL_DEFAULT,
  COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE,
  type LLMMessage,
  type LLMDispatchInput,
  type LLMDispatchOutput,
} from "./dispatch-llm.js";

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
