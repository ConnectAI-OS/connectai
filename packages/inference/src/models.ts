// @cobrain/inference model catalog. The canonical source of truth for
// every model the cobrain brain may invoke through dispatchLLMCall.
//
// This is a deliberate adaptation of Stafr's @stafr/inference-models
// catalog PATTERN (InferenceModelEntry shape, the `as const satisfies
// Record<...>` table, lookupModel, tier typing). cobrain is Anthropic
// only at MVP-0, so we drop Stafr's OpenAI / Gemini / NVIDIA / openclaw
// slug / managed-vs-BYOK machinery and keep a short, task-routed list:
//   - DEFAULT_MODEL: a strong Sonnet-class model for derive, synthesize,
//     and intent-query answering.
//   - INGEST_MODEL: a cheap Haiku-class model for high-volume ingest.
//
// When cobrain adds a provider, extend InferenceProviderKind and add the
// matching entries here; the `as const satisfies` floor flags any place
// that still needs adjustment.

export type InferenceProviderKind = "ANTHROPIC";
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
} as const satisfies Record<string, InferenceModelEntry>;

/** The strong default model for derive / synthesize / query (model-routing-by-task). */
export const DEFAULT_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.CLAUDE_SONNET_4_6;

/** The cheap Haiku-class model for high-volume ingest work. */
export const INGEST_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.CLAUDE_HAIKU_4_5;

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
