// embed: connectai's EMBEDDING chokepoint. The ONE legal entry point for every
// embedding call in the brain. A sibling of dispatchLLMCall (the text
// chokepoint): it shares MOST of dispatchLLMCall's envelope (provider-routing +
// budget gate + audit + hard timeout + fail-closed) over a DISTINCT provider
// endpoint (Ollama /api/embeddings, NOT /api/chat; a managed embeddings endpoint
// in prod, NOT messages.create).
//
// NOT FULL ENVELOPE PARITY: the overload / funds circuit that dispatch-llm.ts
// wires is deliberately NOT part of the embed envelope yet. Both the local
// Ollama path and the prod GATEWAY path are wired; when embed needs the same
// resilience as text, wire the circuit into the GATEWAY arm below (see the TODO
// there). The budget gate, audit, hard timeout, and dim assertion already wrap
// every embed call.
//
// ---------------------------------------------------------------------------
// GATEWAY EMBED + chokepoint. The prod embed path calls the `ai` embedMany
// helper against the shared gatewayProvider (built in gateway.ts). The Ollama
// dev path still uses plain `fetch` to /api/embeddings. This file is one of the
// two legal `ai`-helper importers (with dispatch-llm.ts); @ai-sdk/gateway stays
// confined to gateway.ts. The eslint chokepoint `ignores` lists this file for
// the `ai` restriction.
//
// PRIVACY (.claude/rules/database.md, load-bearing): embeddings are computed
// over DERIVED text ONLY (the caller passes Chunk.derivedText, post-synthesis
// + post-stripEmails). embed() never sees a raw provider body. The input is a
// plain `readonly string[]` of already-derived passages; embed() does not read
// any provider message, subject, or body. As defense in depth embed() rejects
// empty input and (in non-prod) asserts no email address survives in any input
// text, so a future caller cannot accidentally pass an un-stripped body.
// ---------------------------------------------------------------------------

import { embedMany } from "ai";

import { ok, err, type AppResult } from "./result.js";
import {
  resolveDefaultEmbeddingModel,
  lookupEmbeddingModel,
  type InferenceEmbeddingModelEntry,
} from "./models.js";
import { checkWorkspaceBudget } from "./budget.js";
import {
  canonicalize,
  sha256,
  defaultOnCall,
  defaultOnCallFinalized,
  type OnCallHook,
  type OnCallFinalizedHook,
} from "./audit.js";

// Reuse the text chokepoint's shared constants / helpers so the two paths
// behave identically (timeout cap, Ollama base url, fail-closed env check,
// provider-unreachable + timeout error codes).
import {
  LLM_HARD_TIMEOUT_MS,
  ERROR_LLM_PROVIDER_UNREACHABLE,
  ERROR_LLM_HARD_TIMEOUT,
  OLLAMA_BASE_URL_DEFAULT,
} from "./dispatch-llm.js";
import { gatewayProvider } from "./gateway.js";

/** Embedding-specific inference failure (mirrors ERROR_LLM_INFERENCE for the text path). */
export const ERROR_EMBEDDING_INFERENCE = "EMBEDDING_INFERENCE_FAILED";
/** The returned vectors did not match the catalog's pinned `dimensions`. */
export const ERROR_EMBEDDING_DIMENSION_MISMATCH = "EMBEDDING_DIMENSION_MISMATCH";
/** embed() was handed input that is not safe to embed (empty, or a leaked address in non-prod). */
export const ERROR_EMBEDDING_INPUT_REJECTED = "EMBEDDING_INPUT_REJECTED";

function ollamaBaseUrl(): string {
  return process.env["OLLAMA_BASE_URL"] ?? OLLAMA_BASE_URL_DEFAULT;
}

function isNonProd(): boolean {
  const nodeEnv = process.env["NODE_ENV"];
  return nodeEnv === "development" || nodeEnv === "test";
}

// Same email regex as the ingest stripEmails guard. Used ONLY as a non-prod
// tripwire so a caller that forgets to derive/strip its text fails loudly in
// dev/test rather than embedding (and thereby leaking the shape of) an address.
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/;

// ---------------------------------------------------------------------------
// Public types.
// ---------------------------------------------------------------------------

export interface EmbedInput {
  /** Required tenant id: drives the budget gate + audit attribution. */
  readonly workspaceId: string;
  /**
   * Derived text passages to embed. MUST be post-synthesis derived text
   * (Chunk.derivedText), never a raw provider body. One vector is returned
   * per input text, in order.
   */
  readonly texts: readonly string[];
  /** Optional model override: a catalog key (`OLLAMA_EMBED`) or a raw modelId. */
  readonly model?: string;
  /** Pre-call (phase-1) audit hook. Default no-op. */
  readonly onCall?: OnCallHook;
  /** Post-call (phase-2) audit hook. Default no-op. Runs on every exit. */
  readonly onCallFinalized?: OnCallFinalizedHook;
}

export interface EmbedOutput {
  /** One vector per input text, in input order. */
  readonly vectors: number[][];
  /** The resolved modelId the vectors were produced by (also stored on Embedding.model). */
  readonly model: string;
  /** The vector dimension (equals the catalog entry's `dimensions`). */
  readonly dimensions: number;
}

// ---------------------------------------------------------------------------
// Provider-routed embed runner + test seam. Mirrors dispatch-llm.ts's runner.
// The runner takes a resolved model entry + the texts and returns the raw
// vectors. Production routes by provider; tests substitute a deterministic
// stub via __setEmbedRunnerForTests (kept OUT of the public barrel).
// ---------------------------------------------------------------------------

interface EmbedRunnerParams {
  readonly entry: InferenceEmbeddingModelEntry;
  readonly texts: readonly string[];
  readonly abortSignal: AbortSignal;
}

type EmbedRunner = (params: EmbedRunnerParams) => Promise<number[][]>;

/** Marker error: the local Ollama instance is unreachable (mapped to PROVIDER_UNREACHABLE). */
class EmbedOllamaUnreachableError extends Error {
  constructor(
    readonly baseUrl: string,
    cause: unknown,
  ) {
    super(
      `Ollama not reachable at ${baseUrl}; is \`ollama serve\` running? (${cause instanceof Error ? cause.message : String(cause)})`,
      { cause },
    );
    this.name = "EmbedOllamaUnreachableError";
  }
}

interface OllamaEmbeddingsResponse {
  readonly embedding?: number[];
}

/**
 * Ollama embed runner: one non-streaming POST per text to a local
 * `ollama serve`'s /api/embeddings endpoint (plain fetch, NO SDK). A
 * connection failure maps to ERROR_LLM_PROVIDER_UNREACHABLE.
 */
const ollamaEmbedRunner: EmbedRunner = async (params) => {
  const url = `${ollamaBaseUrl()}/api/embeddings`;
  const vectors: number[][] = [];
  for (const text of params.texts) {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        signal: params.abortSignal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: params.entry.modelId, prompt: text }),
      });
    } catch (e) {
      throw new EmbedOllamaUnreachableError(ollamaBaseUrl(), e);
    }
    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      if (response.status === 404 && /model/i.test(bodyText)) {
        throw new EmbedOllamaUnreachableError(
          ollamaBaseUrl(),
          new Error(
            `embedding model "${params.entry.modelId}" is not available. Run: ollama pull ${params.entry.modelId}`,
          ),
        );
      }
      throw new Error(
        `Ollama /api/embeddings returned HTTP ${response.status} ${response.statusText}: ${bodyText.slice(0, 300)}`,
      );
    }
    const data = (await response.json()) as OllamaEmbeddingsResponse;
    const embedding = data.embedding;
    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new Error(
        `Ollama /api/embeddings returned no embedding for model "${params.entry.modelId}"`,
      );
    }
    vectors.push(embedding);
  }
  return vectors;
};

/**
 * Gateway embed runner: a single embedMany call against the shared Vercel AI
 * Gateway provider. The modelId is a gateway embedding slug (default
 * `openai/text-embedding-3-small`). The dimensions provider-option requests a
 * 1024-dim vector (the pinned dim); the gateway forwards it to the underlying
 * provider. runEmbedOnce asserts every returned vector is exactly
 * entry.dimensions, so a provider that ignores the option (returning its native
 * width, e.g. 1536) fails closed rather than corrupting the index.
 */
const gatewayEmbedRunner: EmbedRunner = async (params) => {
  const result = await embedMany({
    model: gatewayProvider.textEmbeddingModel(params.entry.modelId),
    values: [...params.texts],
    providerOptions: { openai: { dimensions: params.entry.dimensions } },
    abortSignal: params.abortSignal,
  });
  return result.embeddings;
};

const productionEmbedRunner: EmbedRunner = async (params) => {
  switch (params.entry.provider) {
    case "OLLAMA":
      return ollamaEmbedRunner(params);
    case "GATEWAY":
      // TODO: wire the overload / funds circuit (the dispatch-llm.ts resilience
      // envelope) into this arm so embed reaches full parity with the text
      // chokepoint. The budget gate, audit, hard timeout, and dim assertion
      // already wrap this call (see embed() / runEmbedOnce).
      return gatewayEmbedRunner(params);
    default: {
      const _exhaustive: never = params.entry.provider;
      throw new Error(`no embed runner for provider ${String(_exhaustive)}`);
    }
  }
};

let _embedRunnerImpl: EmbedRunner = productionEmbedRunner;

/**
 * Test escape hatch: substitute the embed runner so unit/integration tests do
 * not hit the network. Pass null to restore the production binding. Throws
 * under NODE_ENV=production. Kept OUT of the public barrel (tests import it
 * from this source module directly).
 */
export function __setEmbedRunnerForTests(fn: EmbedRunner | null): void {
  if (!isNonProd()) {
    throw new Error("__setEmbedRunnerForTests must not be called in production");
  }
  _embedRunnerImpl = fn ?? productionEmbedRunner;
}

let _embedHardTimeoutMs: number = LLM_HARD_TIMEOUT_MS;

export function __setEmbedHardTimeoutForTests(ms: number | null): void {
  if (!isNonProd()) {
    throw new Error("__setEmbedHardTimeoutForTests must not be called in production");
  }
  _embedHardTimeoutMs = ms ?? LLM_HARD_TIMEOUT_MS;
}

// ---------------------------------------------------------------------------
// embed
// ---------------------------------------------------------------------------

/**
 * Embed derived text passages into dense vectors through the chokepoint
 * envelope. Mirrors dispatchLLMCall: budget gate -> audit phase-1 -> runner
 * (under a hard timeout) -> dimension assertion -> audit phase-2. The
 * 'embedding' budget kind is gated under dailySynthesisBudget (a derive cost).
 */
export async function embed(input: EmbedInput): Promise<AppResult<EmbedOutput>> {
  // ---- INPUT GUARD (privacy + sanity). Reject empty input, and in non-prod
  // trip loudly if any input text still carries an email address (a sign a
  // raw / un-stripped body leaked into the embed path).
  if (input.texts.length === 0) {
    return err({
      code: ERROR_EMBEDDING_INPUT_REJECTED,
      message: "embed() called with no texts",
      statusHint: 400,
    });
  }
  for (const text of input.texts) {
    if (typeof text !== "string" || text.trim().length === 0) {
      return err({
        code: ERROR_EMBEDDING_INPUT_REJECTED,
        message: "embed() input texts must be non-empty derived-text strings",
        statusHint: 400,
      });
    }
    if (isNonProd() && EMAIL_RE.test(text)) {
      return err({
        code: ERROR_EMBEDDING_INPUT_REJECTED,
        message:
          "embed() input contains an email address; embeddings are over derived, " +
          "stripEmails-guarded text only (a raw body must never reach the embed path)",
        statusHint: 400,
      });
    }
  }

  const entry: InferenceEmbeddingModelEntry =
    (input.model ? lookupEmbeddingModel(input.model) : undefined) ??
    resolveDefaultEmbeddingModel();

  // ---- BUDGET GATE (before audit + before any provider call). Embeddings
  // are a derive cost and share the synthesis ceiling ('embedding' kind).
  const budget = await checkWorkspaceBudget(input.workspaceId, "embedding", {});
  if (!budget.ok) {
    return err(budget.error);
  }

  // ---- AUDIT phase 1 (pre-call). Hashes only, never the text bodies.
  const inputHash = sha256(
    canonicalize({ texts: input.texts, model: entry.modelId }),
  );
  const onCall = input.onCall ?? defaultOnCall;
  const onCallFinalized = input.onCallFinalized ?? defaultOnCallFinalized;
  const externalSystem = entry.provider;

  try {
    await onCall({
      workspaceId: input.workspaceId,
      model: entry.modelId,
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

  const result = await runEmbedOnce(input.texts, entry);

  // ---- AUDIT phase 2 (finalize). Runs on every exit path. Hashes only.
  try {
    await onCallFinalized({
      workspaceId: input.workspaceId,
      model: entry.modelId,
      externalSystem,
      inputHash,
      outputHash: result.ok
        ? sha256(canonicalize({ dimensions: result.data.dimensions, count: result.data.vectors.length }))
        : null,
      ok: result.ok,
      errorCode: result.ok ? null : result.error.code,
    });
  } catch (e) {
    console.error(
      `[inference] onCallFinalized (phase-2 audit) hook threw:`,
      (e as Error).message,
    );
  }

  return result;
}

async function runEmbedOnce(
  texts: readonly string[],
  entry: InferenceEmbeddingModelEntry,
): Promise<AppResult<EmbedOutput>> {
  const timeoutSignal = AbortSignal.timeout(_embedHardTimeoutMs);
  const params: EmbedRunnerParams = { entry, texts, abortSignal: timeoutSignal };

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new Error("EMBED_HARD_TIMEOUT"));
    }, _embedHardTimeoutMs);
  });

  try {
    const vectors = await Promise.race([
      _embedRunnerImpl(params),
      timeoutPromise,
    ]);

    // ---- DIMENSION ASSERTION. The catalog `dimensions` is the single source
    // of truth (it equals the schema + HNSW dim). A provider that returns a
    // different-width vector is a hard failure: persisting it would corrupt the
    // index. Fail closed rather than write a mis-dimensioned vector.
    for (const vector of vectors) {
      if (vector.length !== entry.dimensions) {
        return err({
          code: ERROR_EMBEDDING_DIMENSION_MISMATCH,
          message:
            `embedding model ${JSON.stringify(entry.modelId)} returned a ` +
            `${vector.length}-dim vector but the catalog pins ${entry.dimensions}`,
          statusHint: 502,
          details: { modelId: entry.modelId, expected: entry.dimensions, got: vector.length },
        });
      }
    }

    return ok({ vectors, model: entry.modelId, dimensions: entry.dimensions });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "EMBED_HARD_TIMEOUT") {
      return err({
        code: ERROR_LLM_HARD_TIMEOUT,
        message: `embedding call exceeded hard timeout (${_embedHardTimeoutMs}ms)`,
        statusHint: 504,
      });
    }
    if (e instanceof EmbedOllamaUnreachableError) {
      return err({
        code: ERROR_LLM_PROVIDER_UNREACHABLE,
        message: e.message,
        statusHint: 503,
      });
    }
    return err({
      code: ERROR_EMBEDDING_INFERENCE,
      message: `embedding call failed: ${msg}`,
      statusHint: 502,
    });
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
}
