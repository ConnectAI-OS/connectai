// @cobrain/inference model catalog. The canonical source of truth for
// every model the cobrain brain may invoke through dispatchLLMCall.
//
// This is a deliberate adaptation of Stafr's @stafr/inference-models
// catalog PATTERN (InferenceModelEntry shape, the `as const satisfies
// Record<...>` table, lookupModel, tier typing). cobrain ships two
// providers:
//   - ANTHROPIC: the PRODUCTION path. Strong Sonnet-class model for
//     derive, synthesize, and intent-query answering (DEFAULT_MODEL),
//     plus a cheap Haiku-class model for high-volume ingest
//     (INGEST_MODEL).
//   - OLLAMA: a LOCAL-DEV alternative (OLLAMA_LOCAL). Mirrors Stafr's
//     CHAT_MODEL_PROVIDER=ollama path so a developer can run the whole
//     brain against a local `ollama serve` instance with no Anthropic
//     key. Selected by env (COBRAIN_INFERENCE_PROVIDER=ollama) via
//     resolveDefaultModel(); see dispatch-llm.ts for the runner routing.
//
// When cobrain adds another provider, extend InferenceProviderKind and
// add the matching entries here; the `as const satisfies` floor flags
// any place that still needs adjustment.

export type InferenceProviderKind = "ANTHROPIC" | "OLLAMA";
export type InferenceModelTier = "premium" | "standard" | "fast";

export interface InferenceModelEntry {
  /** Stable catalog key, also the value an override passes to dispatchLLMCall. */
  key: string;
  /** Which provider this model is reached through. */
  provider: InferenceProviderKind;
  /** Human-readable label. */
  label: string;
  /** Cost / capability tier hint. */
  tier: InferenceModelTier;
  /** The model ID string sent to the provider SDK (e.g. `claude-sonnet-4-6`). */
  modelId: string;
}

/**
 * Canonical catalog, keyed by catalog key. cobrain's own short list, not
 * Stafr's provider matrix.
 */
export const COBRAIN_MODEL_CATALOG = {
  // Strong default: derive / synthesize / query-answer.
  CLAUDE_SONNET_4_6: {
    key: "CLAUDE_SONNET_4_6",
    provider: "ANTHROPIC",
    label: "Claude Sonnet 4.6",
    tier: "standard",
    modelId: "claude-sonnet-4-6",
  },
  // Cheap, high-volume ingest tier.
  CLAUDE_HAIKU_4_5: {
    key: "CLAUDE_HAIKU_4_5",
    provider: "ANTHROPIC",
    label: "Claude Haiku 4.5",
    tier: "fast",
    modelId: "claude-haiku-4-5",
  },
  // Local-dev alternative reached through a local Ollama instance. The
  // modelId is env-overridable (OLLAMA_MODEL) so a developer can point it
  // at whatever model they have pulled; it defaults to qwen3.5:latest.
  OLLAMA_LOCAL: {
    key: "OLLAMA_LOCAL",
    provider: "OLLAMA",
    label: "Ollama (local)",
    tier: "standard",
    modelId: process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest",
  },
} as const satisfies Record<string, InferenceModelEntry>;

/** The strong default model for derive / synthesize / query (model-routing-by-task). */
export const DEFAULT_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.CLAUDE_SONNET_4_6;

/** The cheap Haiku-class model for high-volume ingest work. */
export const INGEST_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.CLAUDE_HAIKU_4_5;

/** The local-dev Ollama model entry. */
export const OLLAMA_LOCAL_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.OLLAMA_LOCAL;

/**
 * Provider-aware default-model resolver for dispatch. Returns the Ollama
 * local entry when COBRAIN_INFERENCE_PROVIDER === "ollama" (the
 * local-dev path, mirroring Stafr's CHAT_MODEL_PROVIDER switch), else the
 * Anthropic DEFAULT_MODEL (the production path). dispatchLLMCall calls
 * this whenever no explicit `model` override is passed, so flipping the
 * env var routes the default call to the local Ollama instance with no
 * code change and no Anthropic key required.
 */
export function resolveDefaultModel(): InferenceModelEntry {
  if (process.env["COBRAIN_INFERENCE_PROVIDER"] === "ollama") {
    return OLLAMA_LOCAL_MODEL;
  }
  return DEFAULT_MODEL;
}

/** Ordered list of catalog entries. */
export const COBRAIN_MODEL_LIST: readonly InferenceModelEntry[] =
  Object.values(COBRAIN_MODEL_CATALOG);

/**
 * Resolve a catalog entry. Accepts a catalog key (`CLAUDE_SONNET_4_6`)
 * or a raw provider modelId (`claude-sonnet-4-6`). Returns undefined for
 * an unknown value so the caller can fall back to DEFAULT_MODEL.
 */
export function lookupModel(keyOrModelId: string): InferenceModelEntry | undefined {
  const byKey = (COBRAIN_MODEL_CATALOG as Record<string, InferenceModelEntry>)[
    keyOrModelId
  ];
  if (byKey) return byKey;
  return COBRAIN_MODEL_LIST.find((m) => m.modelId === keyOrModelId);
}
