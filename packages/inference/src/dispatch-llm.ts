// dispatchLLMCall: connectai's inference chokepoint. The ONE legal entry
// point for every model call in connectai. Lifted and adapted from Stafr's
// agent-runtime-service/apps/api/src/dispatch/llm.ts.
//
// ---------------------------------------------------------------------------
// PROVIDER CHOICE + RATIONALE (F3 decision, revised to the gateway):
//   connectai routes through the Vercel AI Gateway (@ai-sdk/gateway + the `ai`
//   generateText helper), the same path Stafr's agent-runtime uses. ONE
//   credential (AI_GATEWAY_API_KEY) covers every model across providers
//   (anthropic/* for text, openai/* for embeddings). The provider is built
//   once in gateway.ts (the sole @ai-sdk/gateway importer); this file imports
//   that provider plus generateText only. The funds circuit (circuit.ts)
//   detects the gateway's 402 (and 429/529 overloads) via statusCode.
//
// STREAMING (Option A vs Option B): this file ships Option A
//   (request/response) via generateText, NOT streamText. Stafr's streamText /
//   stepCountIs(50) / heartbeat / tool-loop machinery is STRIPPED: connectai's
//   MVP-0 brain calls are single request/response. The timeout + circuit +
//   budget + audit + retry envelope is kept around a single generateText call.
//   TODO (F8): F8's multi-step loop-svc agent will need tool-call streaming.
//   When it lands, re-introduce a streaming code path here (Option B) behind a
//   flag on LLMDispatchInput; keep the chokepoint guarantee intact.
//
// IMPORTANT: the `ai` call helpers may be imported ONLY from the inference
// runners (this file + embed.ts), and @ai-sdk/gateway ONLY from gateway.ts.
// The no-restricted-imports rule in the repo-root eslint.config.mjs enforces
// this at lint time (CI failure, not a code-review finding).
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { resolve as resolvePath, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { generateText, type ModelMessage } from "ai";
import { z } from "zod";

import { ok, err, type AppResult, type AppError } from "./result.js";
import {
  resolveDefaultModel,
  lookupModel,
  type InferenceModelEntry,
} from "./models.js";
import { checkWorkspaceBudget, type BudgetKind } from "./budget.js";
import {
  isOverloadError,
  openOverloadCircuit,
  isOverloadCircuitOpen,
} from "./circuit.js";
import { gatewayProvider } from "./gateway.js";
import { byoProvider, ByoInferenceMisconfiguredError } from "./byo.js";
import { SelfHostGatewayForbiddenError } from "./deployment.js";
import {
  canonicalize,
  sha256,
  defaultOnCall,
  defaultOnCallFinalized,
  type OnCallHook,
  type OnCallFinalizedHook,
} from "./audit.js";

// ---------------------------------------------------------------------------
// Constants.
// ---------------------------------------------------------------------------

/** Output-contract retries. On contract violation, retry up to twice. */
export const OUTPUT_CONTRACT_MAX_RETRIES = 2;

/**
 * Hard timeout cap on a single model call. A server-side ceiling that
 * fires even if the provider hangs without producing tokens. Five minutes
 * is conservatively above the longest reasonable single-call latency.
 * Test seam: __setLlmHardTimeoutForTests overrides this.
 */
export const LLM_HARD_TIMEOUT_MS = 5 * 60_000;

/** Default max output tokens per call (Anthropic requires max_tokens). */
export const DEFAULT_MAX_TOKENS = 4096;

export const ERROR_LLM_INFERENCE = "LLM_INFERENCE_FAILED";
export const ERROR_OUTPUT_CONTRACT = "OUTPUT_CONTRACT_VIOLATION";
export const ERROR_OUTPUT_CONTRACT_VALIDATOR_THREW =
  "OUTPUT_CONTRACT_VALIDATOR_THREW";
export const ERROR_LLM_HARD_TIMEOUT = "LLM_HARD_TIMEOUT";
export const ERROR_LLM_PROVIDER_OVERLOAD = "LLM_PROVIDER_OVERLOAD";
/** The local Ollama instance could not be reached (connection refused / fetch threw). */
export const ERROR_LLM_PROVIDER_UNREACHABLE = "LLM_PROVIDER_UNREACHABLE";
/**
 * Self-host fail-closed (S3 / TASK-5): a hosted-ConnectAI (GATEWAY) path was
 * attempted in self-host deployment mode. The chokepoint refuses it; the
 * operator must configure local Ollama or a BYO provider.
 */
export const ERROR_SELF_HOST_GATEWAY_FORBIDDEN = "SELF_HOST_GATEWAY_FORBIDDEN";
/**
 * Self-host BYO (S3 / TASK-23): the operator selected the bring-your-own hosted
 * provider (COBRAIN_INFERENCE_PROVIDER=byo) but its required config
 * (BYO_INFERENCE_BASE_URL / BYO_INFERENCE_API_KEY, https) is missing or invalid.
 * A dedicated 400-class code (vs the generic ERROR_LLM_INFERENCE 502) so the
 * operator gets an actionable config error, mirroring the
 * SelfHostGatewayForbiddenError mapping.
 */
export const ERROR_BYO_MISCONFIGURED = "BYO_INFERENCE_MISCONFIGURED";

/** Base URL for the local Ollama instance. Overridable via OLLAMA_BASE_URL. */
export const OLLAMA_BASE_URL_DEFAULT = "http://localhost:11434";

function ollamaBaseUrl(): string {
  return process.env["OLLAMA_BASE_URL"] ?? OLLAMA_BASE_URL_DEFAULT;
}

/**
 * Default-deny (fail-closed) environment check, local to this package (it
 * cannot import apps/api). Non-prod is TRUE only when NODE_ENV is EXACTLY
 * 'development' or 'test'. EVERYTHING ELSE (undefined, '', 'production',
 * 'staging', typos) is treated as production: the mock-seed dev seam stays OFF
 * and the __set*ForTests escape hatches throw. Mirrors apps/api/src/lib/env-mode.
 */
function isNonProd(): boolean {
  const nodeEnv = process.env["NODE_ENV"];
  return nodeEnv === "development" || nodeEnv === "test";
}

// ---------------------------------------------------------------------------
// Public types.
// ---------------------------------------------------------------------------

/** A single conversation message in the chokepoint's provider-neutral shape. */
export interface LLMMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface LLMDispatchInput {
  /** Required tenant id: drives the budget gate, audit attribution, and circuit attribution. */
  readonly workspaceId: string;
  /** Optional correlation id (e.g. the proposed action this call serves). */
  readonly proposedActionId?: string;
  /** System prompt (already assembled by the caller). */
  readonly system: string;
  /** Conversation history. */
  readonly messages: readonly LLMMessage[];
  /**
   * Optional model override: a catalog key (`CLAUDE_SONNET_4_6`) or a raw
   * modelId (`claude-sonnet-4-6`). Defaults to DEFAULT_MODEL.
   */
  readonly model?: string;
  /**
   * Call kind for the budget gate. 'synthesis' gates derive/synthesize
   * (dailySynthesisBudget); 'query' gates intent-query answering. Both
   * are subject to tokenBudget. Defaults to 'query'.
   */
  readonly kind?: BudgetKind;
  /** Optional pre-call token estimate, fed to the budget gate. */
  readonly estimatedTokens?: number;
  /** Max output tokens. Defaults to DEFAULT_MAX_TOKENS. */
  readonly maxTokens?: number;
  /**
   * Sampling temperature. When omitted, the provider's own default is used
   * (Ollama defaults to ~0.8, the gateway/BYO to the model default). The
   * grounded query path (compose / best-effort / planner) passes 0 so the
   * decision is DETERMINISTIC: on the weak self-host tier a default-temperature
   * compose flakily emits INSUFFICIENT_EVIDENCE on grounded passages (CON-97).
   */
  readonly temperature?: number;
  /**
   * Optional output-contract validator. Returns true when the final text
   * validates; false triggers a retry (up to OUTPUT_CONTRACT_MAX_RETRIES).
   */
  readonly validateOutput?: (finalText: string) => boolean;
  /** Pre-call (phase-1) audit hook. Default no-op. */
  readonly onCall?: OnCallHook;
  /** Post-call (phase-2) audit hook. Default no-op. Runs on every exit. */
  readonly onCallFinalized?: OnCallFinalizedHook;
}

export interface LLMDispatchOutput {
  /** Final assistant message text. */
  readonly finalText: string;
  /** Reason the model stopped (`end_turn`, `max_tokens`, `stop_sequence`, …). */
  readonly finishReason: string;
  /** True when output-contract validation passed (or no contract was set). */
  readonly contractOk: boolean;
  /** Total retries triggered by contract violations. */
  readonly contractRetries: number;
}

// ---------------------------------------------------------------------------
// Provider client + test seam.
//
// The runner takes the resolved params and returns { finalText,
// finishReason }. Production binds it to a dispatcher that routes by the
// resolved model's provider: GATEWAY -> gatewayRunner (a generateText call
// through the Vercel AI Gateway), OLLAMA -> ollamaRunner (a plain fetch to a
// local `ollama serve`). Tests substitute a stub via __setRunnerForTests so no
// network is touched; the stub overrides the WHOLE dispatcher, so a test
// runner replaces both provider paths at once.
// ---------------------------------------------------------------------------

interface RunnerParams {
  /** The resolved provider this call routes to (drives runner selection). */
  readonly provider: InferenceModelEntry["provider"];
  readonly modelId: string;
  readonly system: string;
  readonly messages: readonly LLMMessage[];
  readonly maxTokens: number;
  /** Sampling temperature; undefined leaves the provider default in place. */
  readonly temperature?: number;
  readonly abortSignal: AbortSignal;
}

interface RunnerResult {
  readonly finalText: string;
  readonly finishReason: string;
}

type LLMRunner = (params: RunnerParams) => Promise<RunnerResult>;

/**
 * Gateway runner: a single generateText request/response call through the
 * Vercel AI Gateway provider (built once in gateway.ts). The modelId is a
 * gateway slug (e.g. `anthropic/claude-sonnet-4-6`). The provider resolves
 * AI_GATEWAY_API_KEY from the environment internally; no per-call client is
 * cached because gatewayProvider is itself the reusable singleton.
 */
const gatewayRunner: LLMRunner = async (params) => {
  const result = await generateText({
    model: gatewayProvider(params.modelId),
    system: params.system,
    messages: params.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })) as ModelMessage[],
    maxOutputTokens: params.maxTokens,
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    abortSignal: params.abortSignal,
  });
  return {
    finalText: result.text,
    finishReason: result.finishReason ?? "stop",
  };
};

/**
 * BYO runner: a single generateText request/response call through the operator's
 * OWN OpenAI-compatible provider (built once in byo.ts from BYO_INFERENCE_BASE_URL
 * + BYO_INFERENCE_API_KEY). Same shape as gatewayRunner; the modelId is the
 * operator endpoint's chat slug (default gpt-4o-mini, env BYO_CHAT_MODEL). This is
 * a self-host allowed hosted path (REQ-O4): it carries the OPERATOR's credentials,
 * never ConnectAI's.
 */
const byoRunner: LLMRunner = async (params) => {
  const result = await generateText({
    model: byoProvider(params.modelId),
    system: params.system,
    messages: params.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })) as ModelMessage[],
    maxOutputTokens: params.maxTokens,
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    abortSignal: params.abortSignal,
  });
  return {
    finalText: result.text,
    finishReason: result.finishReason ?? "stop",
  };
};

// Minimal shape of the Ollama /api/chat non-streaming response we read.
// `thinking` is present for reasoning ("thinking") models (e.g. qwen3.5),
// which emit their chain-of-thought separately from the final `content`.
interface OllamaChatResponse {
  readonly message?: { readonly content?: string; readonly thinking?: string };
  readonly done_reason?: string;
}

/**
 * Ollama runner: a single non-streaming POST to a local `ollama serve`'s
 * /api/chat endpoint. Uses plain `fetch` (NO new SDK) so the @anthropic
 * SDK chokepoint lint rule is unaffected. A connection failure (the
 * server is not running) is mapped to ERROR_LLM_PROVIDER_UNREACHABLE with
 * a remediation hint rather than a generic inference failure.
 */
const ollamaRunner: LLMRunner = async (params) => {
  const url = `${ollamaBaseUrl()}/api/chat`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: params.abortSignal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: params.modelId,
        stream: false,
        // think:false tells reasoning ("thinking") models (qwen3.x, etc.) to
        // answer DIRECTLY into `content` instead of surfacing their
        // chain-of-thought as the answer. Default false so /query returns the
        // clean final text; OLLAMA_THINK=1 (or true) re-enables thinking for
        // debugging. A non-reasoning model ignores the field.
        think: ollamaThinkEnabled(),
        messages: [
          { role: "system", content: params.system },
          ...params.messages.map((m) => ({ role: m.role, content: m.content })),
        ],
        // temperature is included ONLY when the caller set it (the grounded query
        // path passes 0 for a deterministic compose/arbiter; CON-97). Omitting it
        // otherwise leaves Ollama's own default (~0.8) untouched.
        options: {
          num_predict: params.maxTokens,
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
        },
      }),
    });
  } catch (e) {
    // fetch rejects on a connection failure (ECONNREFUSED) before any
    // HTTP status exists. Surface a clear, actionable error.
    throw new OllamaUnreachableError(ollamaBaseUrl(), e);
  }
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    // 404 with a model-not-found body is the most common local-dev failure
    // after "server down": the model has not been pulled. Surface the exact
    // remediation (the model is in the body) rather than a generic 502.
    if (response.status === 404 && /model/i.test(bodyText)) {
      throw new OllamaUnreachableError(
        ollamaBaseUrl(),
        new Error(
          `model "${params.modelId}" is not available. Run: ollama pull ${params.modelId}`,
        ),
      );
    }
    throw new Error(
      `Ollama /api/chat returned HTTP ${response.status} ${response.statusText}: ${bodyText.slice(0, 300)}`,
    );
  }
  const data = (await response.json()) as OllamaChatResponse;
  // `content` is the answer. With think:false (the default) reasoning models
  // answer directly into `content`, so this is the clean final text. We do NOT
  // silently fall back to the raw `thinking` chain-of-thought scratchpad as the
  // answer (that surfaced "Thinking Process:" noise to /query). If `content` is
  // empty after the call, that is a real failure: surface a clear error rather
  // than returning the model's internal reasoning as if it were the answer.
  const content = (data.message?.content ?? "").trim();
  if (content === "") {
    const hadThinking = (data.message?.thinking ?? "").trim() !== "";
    throw new Error(
      `Ollama returned an empty content answer` +
        (hadThinking
          ? ` (only a 'thinking' scratchpad was produced; not returning chain-of-thought as the answer). ` +
            `If you need raw reasoning, set OLLAMA_THINK=1.`
          : `.`) +
        ` model="${params.modelId}", done_reason=${JSON.stringify(data.done_reason ?? "")}`,
    );
  }
  return {
    finalText: content,
    finishReason: data.done_reason ?? "stop",
  };
};

/**
 * Whether to ask Ollama for the model's chain-of-thought (`think:true`).
 * Default FALSE so reasoning models answer directly into `content` and /query
 * gets the clean final text. Set OLLAMA_THINK=1 / true / yes to re-enable
 * (debugging only).
 */
function ollamaThinkEnabled(): boolean {
  const v = process.env["OLLAMA_THINK"];
  if (v === undefined) return false;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

/**
 * Marker error thrown by ollamaRunner when the local Ollama instance is
 * unreachable. dispatch maps it to ERROR_LLM_PROVIDER_UNREACHABLE.
 */
class OllamaUnreachableError extends Error {
  constructor(
    readonly baseUrl: string,
    cause: unknown,
  ) {
    super(
      `Ollama not reachable at ${baseUrl}; is \`ollama serve\` running? (${cause instanceof Error ? cause.message : String(cause)})`,
      { cause },
    );
    this.name = "OllamaUnreachableError";
  }
}

/**
 * Production runner: routes to the provider-specific runner from the
 * resolved model entry's provider. __setRunnerForTests overrides this
 * whole dispatcher (so a test stub replaces both provider paths).
 */
const productionRunner: LLMRunner = async (params) => {
  switch (params.provider) {
    case "OLLAMA":
      return ollamaRunner(params);
    case "GATEWAY":
      return gatewayRunner(params);
    case "BYO":
      return byoRunner(params);
    default: {
      // Exhaustiveness floor: a new provider must add a runner branch.
      const _exhaustive: never = params.provider;
      throw new Error(`no runner for provider ${String(_exhaustive)}`);
    }
  }
};

let _runnerImpl: LLMRunner = productionRunner;

/**
 * Test escape hatch: substitute the model runner so unit tests do not hit
 * the network. Pass null to restore the production binding. Throws under
 * NODE_ENV=production so the seam cannot be hit from a real prod boot path
 * even if a barrel re-export accidentally surfaces it.
 */
export function __setRunnerForTests(fn: LLMRunner | null): void {
  if (!isNonProd()) {
    throw new Error("__setRunnerForTests must not be called in production");
  }
  _runnerImpl = fn ?? productionRunner;
}

// Test-only seam for the hard-timeout budget.
let _llmHardTimeoutMs: number = LLM_HARD_TIMEOUT_MS;

export function __setLlmHardTimeoutForTests(ms: number | null): void {
  if (!isNonProd()) {
    throw new Error("__setLlmHardTimeoutForTests must not be called in production");
  }
  _llmHardTimeoutMs = ms ?? LLM_HARD_TIMEOUT_MS;
}

// ---------------------------------------------------------------------------
// COBRAIN_LLM_MOCK_SEED: dev/test transcript replay seam.
//
// When COBRAIN_LLM_MOCK_SEED=<seed-name> is set AND isNonProd() (NODE_ENV is
// EXACTLY 'development' or 'test'; default-deny / fail-closed),
// the chokepoint short-circuits a real model call by loading a fixture at
// `test-fixtures/llm-transcripts/<seed>.json` (resolved relative to the
// package dir so it works under tsx and built dist) and replaying it.
//
// Production IGNORES the env var. The explicit __setRunnerForTests hook
// still wins when set, so a vitest test that stubs a runner directly can
// do so without clearing the env var.
//
// Fixture shape:
//   { "finalText": "...", "finishReason": "end_turn", "steps": [...] }
// finishReason and steps are optional.
// ---------------------------------------------------------------------------

export const COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE =
  "COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE";

const MockSeedTranscriptSchema = z
  .object({
    finalText: z.string({
      error: (issue) =>
        issue.input === undefined
          ? "missing required field finalText"
          : "finalText must be a string",
    }),
    finishReason: z.string().optional(),
    steps: z.array(z.unknown()).optional(),
  })
  .passthrough();

interface MockSeedTranscript {
  readonly finalText: string;
  readonly finishReason?: string;
  readonly steps?: ReadonlyArray<unknown>;
}

const _seedTranscriptCache = new Map<string, MockSeedTranscript>();

// Resolve the package directory so the fixtures dir is found regardless
// of the test runner's cwd (vitest runs from the package root; a
// monorepo-root runner would have a different cwd). Anchored on this
// module's own URL.
const _packageDir = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");

function resolveTranscriptPath(seed: string): string {
  // Sanitize the seed name to a safe filename: alphanumeric + dash + dot
  // + underscore only, no path separators.
  if (!/^[a-zA-Z0-9._-]+$/.test(seed)) {
    throw new Error(
      `COBRAIN_LLM_MOCK_SEED rejected: seed name must match [a-zA-Z0-9._-]+, got ${JSON.stringify(seed)}`,
    );
  }
  return resolvePath(_packageDir, "test-fixtures/llm-transcripts", `${seed}.json`);
}

function loadSeedTranscript(seed: string): MockSeedTranscript {
  const cached = _seedTranscriptCache.get(seed);
  if (cached) return cached;
  const path = resolveTranscriptPath(seed);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(
      `COBRAIN_LLM_MOCK_SEED ${JSON.stringify(seed)} could not load transcript at ${path}: ${(e as Error).message}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(
      `COBRAIN_LLM_MOCK_SEED ${JSON.stringify(seed)} transcript is not valid JSON: ${(e as Error).message}`,
    );
  }
  // Zod-validate. A malformed fixture throws a structured
  // COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE error rather than silent coercion.
  const validation = MockSeedTranscriptSchema.safeParse(parsed);
  if (!validation.success) {
    const issueSummary = validation.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(
      `${COBRAIN_LLM_MOCK_SEED_INVALID_FIXTURE} ${JSON.stringify(seed)} transcript ${issueSummary}`,
    );
  }
  const transcript: MockSeedTranscript = {
    finalText: validation.data.finalText,
    finishReason: validation.data.finishReason,
    steps: validation.data.steps,
  };
  _seedTranscriptCache.set(seed, transcript);
  return transcript;
}

/** Whether the mock seam should activate for the current process. */
function mockSeedActive(): string | null {
  const seed = process.env["COBRAIN_LLM_MOCK_SEED"];
  if (!seed) return null;
  // Fail-closed: the seam activates ONLY in a recognized dev/test env; any
  // unknown/unset/production NODE_ENV ignores the env var entirely.
  if (!isNonProd()) return null;
  return seed;
}

/** Test-only cache reset (fixtures are read once and cached). */
export function __resetMockSeedCacheForTests(): void {
  if (!isNonProd()) {
    throw new Error("__resetMockSeedCacheForTests must not be called in production");
  }
  _seedTranscriptCache.clear();
}

// ---------------------------------------------------------------------------
// Overload-circuit mapping. Re-pointed from Stafr's gateway-402 helper to
// the Anthropic SDK's overload/credit error class (see circuit.ts). The
// detector unwraps RetryError-style `.errors[]` and single-level `.cause`
// chains. Called from every catch site (defense in depth).
// ---------------------------------------------------------------------------

function tryHandleOverload(
  e: unknown,
  ctx: { workspaceId: string; proposedActionId?: string },
): AppError | null {
  if (!isOverloadError(e)) return null;
  const justOpened = openOverloadCircuit();
  // Operator-readable log line on every overload so a downstream alert
  // failure does not leave the operator blind. (connectai has no Discord
  // alert wired at F3; a future stage attaches one on `justOpened`.)
  console.error(
    `[ALERT][inference] provider returned an overload/credit error ` +
      `(workspaceId=${ctx.workspaceId}${ctx.proposedActionId ? ` proposedActionId=${ctx.proposedActionId}` : ""})` +
      `${justOpened ? " (circuit opened for 60s)" : ""}`,
  );
  return {
    code: ERROR_LLM_PROVIDER_OVERLOAD,
    message: "model provider returned an overload / insufficient-credit error",
    statusHint: 429,
  };
}

// ---------------------------------------------------------------------------
// dispatchLLMCall
// ---------------------------------------------------------------------------

export async function dispatchLLMCall(
  input: LLMDispatchInput,
): Promise<AppResult<LLMDispatchOutput>> {
  // No explicit override -> the provider-aware default. With
  // COBRAIN_INFERENCE_PROVIDER=ollama this routes the default call to the
  // local Ollama instance; otherwise it is the Anthropic DEFAULT_MODEL.
  //
  // SELF-HOST FAIL-CLOSED: resolveDefaultModel() throws SelfHostGatewayForbidden
  // in self-host mode when the default resolves to the billed GATEWAY (the
  // resolver-level defence-in-depth check). Map that to a structured error so
  // the caller gets a clean fail-closed result, not an uncaught throw. (A model
  // OVERRIDE bypasses the resolver; the chokepoint guard inside the runner still
  // catches it and maps it below via runOnce's catch.)
  let modelEntry: InferenceModelEntry;
  try {
    modelEntry =
      (input.model ? lookupModel(input.model) : undefined) ?? resolveDefaultModel();
  } catch (e) {
    if (e instanceof SelfHostGatewayForbiddenError) {
      return err({
        code: ERROR_SELF_HOST_GATEWAY_FORBIDDEN,
        message: e.message,
        statusHint: 403,
      });
    }
    throw e;
  }
  const kind: BudgetKind = input.kind ?? "query";

  // ---- BUDGET GATE: runs BEFORE the audit hook and BEFORE any SDK call.
  // An over-budget workspace cannot spend.
  const budget = await checkWorkspaceBudget(input.workspaceId, kind, {
    estimatedTokens: input.estimatedTokens,
  });
  if (!budget.ok) {
    return err(budget.error);
  }

  // ---- OVERLOAD CIRCUIT: fail fast while open. A prior overload tripped
  // the per-replica circuit (see circuit.ts); refuse every call during the
  // cooldown window so we do not hammer a provider that just shed load.
  // Checked AFTER the budget gate (an over-budget tenant is denied first)
  // and BEFORE the audit hook / any runner call.
  if (isOverloadCircuitOpen()) {
    return err({
      code: ERROR_LLM_PROVIDER_OVERLOAD,
      message: "overload circuit open; refusing call during cooldown",
      statusHint: 429,
    });
  }

  // ---- AUDIT phase 1 (pre-call). Hashes only, never raw bodies
  // (database.md). Default no-op until F7 attaches the durable ledger.
  const inputHash = sha256(
    canonicalize({
      system: input.system,
      messages: input.messages,
      model: modelEntry.modelId,
    }),
  );
  const onCall = input.onCall ?? defaultOnCall;
  const onCallFinalized = input.onCallFinalized ?? defaultOnCallFinalized;
  const externalSystem = modelEntry.provider; // 'GATEWAY' | 'OLLAMA'

  try {
    await onCall({
      workspaceId: input.workspaceId,
      proposedActionId: input.proposedActionId,
      model: modelEntry.modelId,
      externalSystem,
      inputHash,
    });
  } catch (e) {
    return err({
      code: "AUDIT_INFRA_FAILURE",
      message: `onCall (phase-1 audit) hook threw: ${(e as Error).message}`,
      statusHint: 500,
    });
  }

  // ---- Output-contract retry loop. Each attempt that produces final text
  // but fails validation counts as one retry. Audit finalizes ONCE on exit.
  let attempt = 0;
  let lastResult: AppResult<LLMDispatchOutput> | null = null;

  while (attempt <= OUTPUT_CONTRACT_MAX_RETRIES) {
    // ---- BUDGET GATE per attempt. The first iteration is already covered
    // by the gate above; re-run it before every RETRY (attempt > 0) so a
    // workspace at its ceiling cannot spend 3x through the retry loop. One
    // extra DB read per retry is acceptable (F3 spec ic-1). A retry that
    // newly exceeds budget is terminal.
    if (attempt > 0) {
      const retryBudget = await checkWorkspaceBudget(input.workspaceId, kind, {
        estimatedTokens: input.estimatedTokens,
      });
      if (!retryBudget.ok) {
        lastResult = err(retryBudget.error);
        break;
      }
    }

    let runResult: AppResult<RunnerResult>;
    try {
      runResult = await runOnce(input, modelEntry);
    } catch (e) {
      // Defense in depth: runOnce maps its own failures to AppResult, but
      // any path that throws past it (e.g. a future helper) lands here.
      const overloadMapped = tryHandleOverload(e, input);
      lastResult = err(
        overloadMapped ?? {
          code: ERROR_LLM_INFERENCE,
          message: e instanceof Error ? e.message : String(e),
          statusHint: 502,
        },
      );
      break;
    }

    if (!runResult.ok) {
      // A provider / inference failure is terminal: do not retry.
      lastResult = err(runResult.error);
      break;
    }

    const finalText = runResult.data.finalText;
    let contractOk: boolean;
    try {
      contractOk = input.validateOutput ? input.validateOutput(finalText) : true;
    } catch (validationErr) {
      lastResult = err({
        code: ERROR_OUTPUT_CONTRACT_VALIDATOR_THREW,
        message: `output contract validator threw: ${validationErr instanceof Error ? validationErr.message : "unknown"}`,
        statusHint: 500,
      });
      break;
    }

    if (contractOk) {
      lastResult = ok({
        finalText,
        finishReason: runResult.data.finishReason,
        contractOk: true,
        contractRetries: attempt,
      });
      break;
    }

    // Contract violated: retry if we still have budget.
    attempt++;
    if (attempt > OUTPUT_CONTRACT_MAX_RETRIES) {
      lastResult = err({
        code: ERROR_OUTPUT_CONTRACT,
        message: "model output failed output-contract validation after retries",
        statusHint: 422,
        details: { retries: attempt - 1 },
      });
      break;
    }
    // Otherwise loop with the same input.
  }

  if (!lastResult) {
    // Defensive: the loop always assigns lastResult.
    lastResult = err({
      code: ERROR_LLM_INFERENCE,
      message: "dispatchLLMCall exited without producing a result",
      statusHint: 500,
    });
  }

  // ---- AUDIT phase 2 (finalize). Runs on EVERY exit path so a future
  // ledger has no orphaned PENDING rows. Hashes only.
  try {
    await onCallFinalized({
      workspaceId: input.workspaceId,
      proposedActionId: input.proposedActionId,
      model: modelEntry.modelId,
      externalSystem,
      inputHash,
      outputHash: lastResult.ok
        ? sha256(canonicalize({ finalText: lastResult.data.finalText }))
        : null,
      ok: lastResult.ok,
      errorCode: lastResult.ok ? null : lastResult.error.code,
    });
  } catch (e) {
    // A finalize failure must not mask the call result. Log and continue.
    console.error(
      `[inference] onCallFinalized (phase-2 audit) hook threw:`,
      (e as Error).message,
    );
  }

  return lastResult;
}

// ---------------------------------------------------------------------------
// runOnce: a single request/response model call. Caller wraps with retry.
// ---------------------------------------------------------------------------

async function runOnce(
  input: LLMDispatchInput,
  modelEntry: InferenceModelEntry,
): Promise<AppResult<RunnerResult>> {
  const timeoutSignal = AbortSignal.timeout(_llmHardTimeoutMs);
  const params: RunnerParams = {
    provider: modelEntry.provider,
    modelId: modelEntry.modelId,
    system: input.system,
    messages: input.messages,
    maxTokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    abortSignal: timeoutSignal,
  };

  // Resolve the runner: the COBRAIN_LLM_MOCK_SEED seam replays a canned
  // transcript in dev/test; the explicit __setRunnerForTests hook still
  // wins when set (so a vitest stub does not need to clear the env var).
  let runner: LLMRunner = _runnerImpl;
  if (_runnerImpl === productionRunner) {
    const seed = mockSeedActive();
    if (seed) {
      const transcript = loadSeedTranscript(seed);
      runner = async () => ({
        finalText: transcript.finalText,
        finishReason: transcript.finishReason ?? "end_turn",
      });
    }
  }

  // Race the call against a hard timeout. The abort signal is the
  // belt; this race is the suspenders (a test stub may ignore the signal).
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new Error("LLM_HARD_TIMEOUT"));
    }, _llmHardTimeoutMs);
  });

  try {
    const result = await Promise.race([runner(params), timeoutPromise]);
    return ok(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "LLM_HARD_TIMEOUT") {
      return err({
        code: ERROR_LLM_HARD_TIMEOUT,
        message: `LLM call exceeded hard timeout (${_llmHardTimeoutMs}ms)`,
        statusHint: 504,
      });
    }
    // SELF-HOST FAIL-CLOSED: a GATEWAY model OVERRIDE that bypassed the resolver
    // still hits the guarded gatewayProvider inside gatewayRunner, which throws
    // SelfHostGatewayForbiddenError. Map it to the dedicated code so an override
    // and the default selection fail closed identically.
    if (e instanceof SelfHostGatewayForbiddenError) {
      return err({
        code: ERROR_SELF_HOST_GATEWAY_FORBIDDEN,
        message: e.message,
        statusHint: 403,
      });
    }
    // SELF-HOST BYO MISCONFIGURED: the operator selected COBRAIN_INFERENCE_PROVIDER=byo
    // but the endpoint config (base URL / key / https) is missing or invalid. Map to a
    // dedicated config code (mirrors the gateway-forbidden mapping) so the operator gets
    // an actionable error rather than a generic 502 inference failure.
    if (e instanceof ByoInferenceMisconfiguredError) {
      return err({
        code: ERROR_BYO_MISCONFIGURED,
        message: e.message,
        statusHint: 400,
      });
    }
    // Local-dev Ollama down: surface a distinct, actionable error rather
    // than a generic inference failure. (The overload circuit is a
    // gateway-specific concern and is not tripped by this path.)
    if (e instanceof OllamaUnreachableError) {
      return err({
        code: ERROR_LLM_PROVIDER_UNREACHABLE,
        message: e.message,
        statusHint: 503,
      });
    }
    const overloadMapped = tryHandleOverload(e, input);
    if (overloadMapped) return err(overloadMapped);
    return err({
      code: ERROR_LLM_INFERENCE,
      message: `model call failed: ${msg}`,
      statusHint: 502,
    });
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
}
