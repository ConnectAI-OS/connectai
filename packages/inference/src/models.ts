// @connectai/inference model catalog. The canonical source of truth for
// every model the connectai brain may invoke through dispatchLLMCall.
//
// ---------------------------------------------------------------------------
// D5 DECISION (M1, orchestrator-resolved): the pinned embedding dimension is
// 1024, and the dev embedding model is `mxbai-embed-large` (Ollama). The
// `dimensions` field on COBRAIN_EMBEDDING_CATALOG is the SINGLE SOURCE OF
// TRUTH for the pinned vector dim: it MUST equal the schema column type
// (`Embedding.vector vector(1024)`) and the HNSW index dim
// (manual-indexes.sql). Rationale: no clean local Ollama model emits 1536
// (nomic-embed-text is 768, mxbai-embed-large / bge-m3 are 1024); 1024 also
// unifies with TASK-4's DerivedEntity.resolutionEmbedding vector(1024), so
// the brain has ONE embedding dim. The prod entry is named here (a 1024-dim
// managed model, validated in M7) so the prod swap is one line.
//
// This is a deliberate adaptation of Stafr's @stafr/inference-models
// catalog PATTERN (InferenceModelEntry shape, the `as const satisfies
// Record<...>` table, lookupModel, tier typing). connectai ships two
// providers:
//   - GATEWAY: the PRODUCTION path, routed through the Vercel AI Gateway
//     (one AI_GATEWAY_API_KEY for every model). A strong Sonnet-class slug
//     for derive, synthesize, and intent-query answering (DEFAULT_MODEL),
//     plus a cheap Haiku-class slug for high-volume ingest (INGEST_MODEL),
//     and an OpenAI embedding slug for the embed path (PROD_EMBED). Model
//     ids are `provider/model` gateway slugs (e.g. anthropic/claude-...).
//   - OLLAMA: a LOCAL-DEV alternative (OLLAMA_LOCAL). Mirrors Stafr's
//     CHAT_MODEL_PROVIDER=ollama path so a developer can run the whole
//     brain against a local `ollama serve` instance with no gateway
//     key. Selected by env (COBRAIN_INFERENCE_PROVIDER=ollama) via
//     resolveDefaultModel(); see dispatch-llm.ts for the runner routing.
//
// When connectai adds another provider, extend InferenceProviderKind and
// add the matching entries here; the `as const satisfies` floor flags
// any place that still needs adjustment.

// GATEWAY: ConnectAI's billed Vercel AI Gateway (cloud). OLLAMA: local on-box
// inference (self-host default / dev). BYO: the operator's OWN OpenAI-compatible
// hosted endpoint (self-host, REQ-O4; their baseURL + key, see byo.ts). In
// self-host deployment mode the allowed providers are OLLAMA or BYO; the
// GATEWAY path is fail-closed-forbidden at the chokepoint (gateway.ts).
import {
  assertSelfHostGatewayAllowed,
  resolveInferenceMode,
} from "./deployment.js";

export type InferenceProviderKind = "GATEWAY" | "OLLAMA" | "BYO";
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
 * Canonical catalog, keyed by catalog key. connectai's own short list, not
 * Stafr's provider matrix.
 */
export const COBRAIN_MODEL_CATALOG = {
  // Strong default: derive / synthesize / query-answer.
  CLAUDE_SONNET_4_6: {
    key: "CLAUDE_SONNET_4_6",
    provider: "GATEWAY",
    label: "Claude Sonnet 4.6",
    tier: "standard",
    // Gateway model slug (provider/model). Routed through the Vercel AI Gateway.
    modelId: "anthropic/claude-sonnet-4-6",
  },
  // Cheap, high-volume ingest tier.
  CLAUDE_HAIKU_4_5: {
    key: "CLAUDE_HAIKU_4_5",
    provider: "GATEWAY",
    label: "Claude Haiku 4.5",
    tier: "fast",
    modelId: "anthropic/claude-haiku-4-5",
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
  // BYO (bring-your-own) hosted text model: the self-host operator's OWN
  // OpenAI-compatible endpoint (REQ-O4, TASK-23). The modelId is the slug the
  // operator's endpoint exposes, env-overridable via BYO_CHAT_MODEL (default
  // gpt-4o-mini, a common OpenAI-compatible chat slug). The baseURL + key live
  // in byo.ts (env-sourced). Selected via COBRAIN_INFERENCE_PROVIDER=byo.
  BYO_HOSTED: {
    key: "BYO_HOSTED",
    provider: "BYO",
    label: "BYO hosted (operator OpenAI-compatible)",
    tier: "standard",
    modelId: process.env["BYO_CHAT_MODEL"] ?? "gpt-4o-mini",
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

/** The BYO hosted text model entry (self-host, operator's own endpoint). */
export const BYO_HOSTED_MODEL: InferenceModelEntry =
  COBRAIN_MODEL_CATALOG.BYO_HOSTED;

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
  // resolveInferenceMode is the SHARED strict resolver: "ollama" -> local,
  // "byo" -> byo, anything else -> hosted (the gateway). Routing through it means
  // dispatch and the operator health probe are provably one source of truth (the
  // strict matching cannot drift between them).
  const mode = resolveInferenceMode();
  if (mode === "local") {
    return OLLAMA_LOCAL_MODEL;
  }
  if (mode === "byo") {
    return BYO_HOSTED_MODEL;
  }
  // Else the ConnectAI-billed GATEWAY default. In self-host mode this is the
  // forbidden path: fail closed HERE too (defence in depth) so a misconfigured
  // self-host that never overrides the model still gets a clear error early.
  // The structural guarantee is the chokepoint guard in gateway.ts; this is the
  // convenience early-signal, not the only guard.
  assertSelfHostGatewayAllowed();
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

// ---------------------------------------------------------------------------
// EMBEDDING CATALOG (D5). A separate sub-catalog: embeddings are a distinct
// provider endpoint (Ollama /api/embeddings, NOT /api/chat), so they get
// their own entry shape carrying the pinned `dimensions`. The `dimensions`
// value is load-bearing: the schema column and HNSW index are pinned to it.
// ---------------------------------------------------------------------------

/** The pinned embedding dimension for the whole brain (D5). Schema + HNSW must equal this. */
export const COBRAIN_EMBEDDING_DIM = 1024 as const;

export interface InferenceEmbeddingModelEntry {
  /** Stable catalog key, also the value an override passes to embed(). */
  key: string;
  /** Which provider this embedding model is reached through. */
  provider: InferenceProviderKind;
  /** Human-readable label. */
  label: string;
  /** The model ID string sent to the provider (e.g. `mxbai-embed-large`). */
  modelId: string;
  /** Output vector dimension. MUST equal COBRAIN_EMBEDDING_DIM (the pinned dim). */
  dimensions: number;
}

/**
 * Embedding catalog. OLLAMA_EMBED is the local-dev path (mxbai-embed-large,
 * 1024-dim, modelId env-overridable via OLLAMA_EMBED_MODEL so a developer can
 * point it at another 1024-dim local model). The prod entry is a named
 * 1024-dim managed model, validated in M7; swapping providers is one line.
 */
export const COBRAIN_EMBEDDING_CATALOG = {
  OLLAMA_EMBED: {
    key: "OLLAMA_EMBED",
    provider: "OLLAMA",
    label: "Ollama embeddings (local)",
    modelId: process.env["OLLAMA_EMBED_MODEL"] ?? "mxbai-embed-large",
    dimensions: COBRAIN_EMBEDDING_DIM,
  },
  // Production embedding model, reached through the Vercel AI Gateway (the
  // GATEWAY provider slot). Default is OpenAI text-embedding-3-small requested
  // at 1024 dims (the gateway forwards the dimensions provider-option; see
  // embed.ts). Anthropic has no embeddings model, so the embed path uses an
  // OpenAI gateway slug while text uses an anthropic/ slug, all under ONE
  // AI_GATEWAY_API_KEY. modelId is env-overridable via COBRAIN_PROD_EMBED_MODEL
  // (any gateway embedding slug). Its emitted dimension MUST equal 1024 (the
  // pinned dim) or the runEmbedOnce assertion fails closed, protecting the
  // schema + HNSW index from drift.
  PROD_EMBED: {
    key: "PROD_EMBED",
    provider: "GATEWAY",
    label: "OpenAI text-embedding-3-small via gateway (1024-dim)",
    modelId:
      process.env["COBRAIN_PROD_EMBED_MODEL"] ?? "openai/text-embedding-3-small",
    dimensions: COBRAIN_EMBEDDING_DIM,
  },
  // BYO (bring-your-own) embedding model: the self-host operator's OWN
  // OpenAI-compatible endpoint (REQ-O4, TASK-23). modelId env-overridable via
  // BYO_EMBED_MODEL (default text-embedding-3-small). IMPORTANT: the emitted
  // dimension MUST equal 1024 (the pinned dim) or runEmbedOnce's assertion
  // fails closed, protecting the schema + HNSW index. The operator must point
  // BYO_EMBED_MODEL at a 1024-dim model (or one whose endpoint honors a 1024
  // dimensions request); a mis-dimensioned BYO embed model is a hard failure,
  // not silent index corruption.
  BYO_EMBED: {
    key: "BYO_EMBED",
    provider: "BYO",
    label: "BYO embeddings (operator OpenAI-compatible, 1024-dim)",
    modelId: process.env["BYO_EMBED_MODEL"] ?? "text-embedding-3-small",
    dimensions: COBRAIN_EMBEDDING_DIM,
  },
} as const satisfies Record<string, InferenceEmbeddingModelEntry>;

/** The local-dev Ollama embedding entry. */
export const OLLAMA_EMBED_MODEL: InferenceEmbeddingModelEntry =
  COBRAIN_EMBEDDING_CATALOG.OLLAMA_EMBED;

/** The production embedding entry (M7-validated). */
export const PROD_EMBED_MODEL: InferenceEmbeddingModelEntry =
  COBRAIN_EMBEDDING_CATALOG.PROD_EMBED;

/** The BYO hosted embedding entry (self-host, operator's own endpoint). */
export const BYO_EMBED_MODEL: InferenceEmbeddingModelEntry =
  COBRAIN_EMBEDDING_CATALOG.BYO_EMBED;

/** Ordered list of embedding catalog entries. */
export const COBRAIN_EMBEDDING_LIST: readonly InferenceEmbeddingModelEntry[] =
  Object.values(COBRAIN_EMBEDDING_CATALOG);

/**
 * Provider-aware default-embedding-model resolver, mirroring
 * resolveDefaultModel(). Returns the Ollama embed entry when
 * COBRAIN_INFERENCE_PROVIDER === "ollama" (the local-dev path), else the prod
 * managed embedding entry. embed() calls this when no explicit model override
 * is passed, so flipping the env var routes embedding to the local Ollama
 * instance with no code change.
 */
export function resolveDefaultEmbeddingModel(): InferenceEmbeddingModelEntry {
  // Same SHARED strict resolver as resolveDefaultModel (one source of truth).
  const mode = resolveInferenceMode();
  if (mode === "local") {
    return OLLAMA_EMBED_MODEL;
  }
  if (mode === "byo") {
    return BYO_EMBED_MODEL;
  }
  // Else the ConnectAI-billed GATEWAY embedding default. Same self-host
  // fail-closed cross-check as resolveDefaultModel (the chokepoint guard in
  // gateway.ts is the structural guarantee; this is the early signal).
  assertSelfHostGatewayAllowed();
  return PROD_EMBED_MODEL;
}

/**
 * Resolve an embedding catalog entry. Accepts a catalog key (`OLLAMA_EMBED`)
 * or a raw provider modelId (`mxbai-embed-large`). Returns undefined for an
 * unknown value so the caller can fall back to the default.
 */
export function lookupEmbeddingModel(
  keyOrModelId: string,
): InferenceEmbeddingModelEntry | undefined {
  const byKey = (
    COBRAIN_EMBEDDING_CATALOG as Record<string, InferenceEmbeddingModelEntry>
  )[keyOrModelId];
  if (byKey) return byKey;
  return COBRAIN_EMBEDDING_LIST.find((m) => m.modelId === keyOrModelId);
}
