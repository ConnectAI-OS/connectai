// S7 (TASK-20, REQ-O3 / REQ-S2): the operator-facing inference setup config the first-run wizard's
// inference step reads and writes. This is the operator-facing local|byo abstraction layered on top
// of the endpoint-first runtime contract (the query path routes through the self-host BYO provider).
//
// Two shapes:
//   - SetupInferenceConfig (public): the non-secret facts the wizard renders / edits. It NEVER
//     echoes the API key; it reports only `apiKeyConfigured` (a boolean).
//   - PersistedSetupInferenceConfig (internal): the full record persisted to the vault, including
//     the API key. readSetupInferenceRuntimeConfig returns this for the models routes that need the
//     resolved endpoint; readSetupInferenceConfig returns the public projection.
//
// PERSISTENCE: the config is a single vault secret (SELFHOST_INFERENCE_CONFIG_SECRET). On read, if the
// secret is absent / unparseable (a fresh box, or a non-selfhost env with no local secret store), we
// fall back to env-derived defaults so the wizard always has a coherent starting point.
//
// MATERIALIZE: saving the config also materializes it into the live process env (the same env vars
// @connectai/inference reads), so a runtime reconfiguration takes effect without a restart, and
// resets the cached BYO provider so the next inference call rebuilds against the new endpoint.
//
// No em dashes (CLAUDE.md).

import { z } from "zod";
import { readSecret, writeSecret } from "@connectai/vault";
import { resetByoProviderCacheForConfigChange } from "@connectai/inference";

export const SELFHOST_INFERENCE_CONFIG_SECRET = "selfhost_inference_config";
export const LOCAL_STARTER_ENDPOINT_URL = "http://host.docker.internal:11434/v1";
export const LOCAL_STARTER_CHAT_MODEL = "qwen2.5:1.5b";
export const LOCAL_STARTER_EMBED_MODEL = "mxbai-embed-large";

export type SetupInferenceProvider = "local" | "byo";

/** The non-secret, operator-facing inference config the wizard renders and edits. */
export interface SetupInferenceConfig {
  provider: SetupInferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
  apiKeyConfigured: boolean;
  isDefaultStarterEndpoint: boolean;
}

/** The full record persisted to the vault (includes the API key; never returned to the client). */
interface PersistedSetupInferenceConfig {
  provider: SetupInferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
  apiKey: string;
}

const PersistedSetupInferenceConfigSchema = z.object({
  provider: z.enum(["local", "byo"]),
  endpointUrl: z.string().trim().min(1),
  chatModel: z.string().trim().min(1),
  embedModel: z.string().trim().min(1),
  apiKey: z.string().optional().default(""),
});

const SetupInferenceConfigInputSchema = z.object({
  provider: z.enum(["local", "byo"]),
  endpointUrl: z.string().trim().optional(),
  chatModel: z.string().trim().optional(),
  embedModel: z.string().trim().optional(),
  apiKey: z.string().optional(),
});

export type SetupInferenceConfigInput = z.infer<typeof SetupInferenceConfigInputSchema>;

function isLocalOnlyHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "[::1]" ||
    h === "::1" ||
    h === "host.docker.internal" ||
    h.endsWith(".localhost")
  );
}

function normalizeUrl(raw: string): string {
  return new URL(raw).toString().replace(/\/$/, "");
}

function sameUrl(a: string, b: string): boolean {
  try {
    return normalizeUrl(a) === normalizeUrl(b);
  } catch {
    return false;
  }
}

function isDefaultStarterTuple(config: {
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
}): boolean {
  return (
    sameUrl(config.endpointUrl, LOCAL_STARTER_ENDPOINT_URL) &&
    config.chatModel === LOCAL_STARTER_CHAT_MODEL &&
    config.embedModel === LOCAL_STARTER_EMBED_MODEL
  );
}

function deriveConfigFromEnv(): PersistedSetupInferenceConfig {
  const endpointUrl =
    (process.env["INFERENCE_URL"] ?? process.env["BYO_INFERENCE_BASE_URL"] ?? LOCAL_STARTER_ENDPOINT_URL).trim() ||
    LOCAL_STARTER_ENDPOINT_URL;
  const chatModel =
    (process.env["INFERENCE_MODEL"] ?? process.env["BYO_CHAT_MODEL"] ?? LOCAL_STARTER_CHAT_MODEL).trim() ||
    LOCAL_STARTER_CHAT_MODEL;
  const embedModel =
    (process.env["INFERENCE_EMBED_MODEL"] ?? process.env["BYO_EMBED_MODEL"] ?? LOCAL_STARTER_EMBED_MODEL).trim() ||
    LOCAL_STARTER_EMBED_MODEL;
  const apiKey =
    (process.env["INFERENCE_API_KEY"] ?? process.env["BYO_INFERENCE_API_KEY"] ?? "").trim();

  return {
    provider: isDefaultStarterTuple({ endpointUrl, chatModel, embedModel }) ? "local" : "byo",
    endpointUrl,
    chatModel,
    embedModel,
    apiKey,
  };
}

function toPublicConfig(config: PersistedSetupInferenceConfig): SetupInferenceConfig {
  return {
    provider: config.provider,
    endpointUrl: config.endpointUrl,
    chatModel: config.chatModel,
    embedModel: config.embedModel,
    apiKeyConfigured: config.apiKey.trim().length > 0,
    isDefaultStarterEndpoint: isDefaultStarterTuple(config),
  };
}

/**
 * Map the operator-facing OpenAI-compatible endpoint (`.../v1`) to the bare Ollama admin base URL
 * (no `/v1` suffix), which is what the /api/tags + /api/pull admin endpoints live under. A non-`/v1`
 * URL is returned host-rooted unchanged.
 */
export function localOllamaAdminBaseUrl(endpointUrl: string): string {
  const parsed = new URL(endpointUrl);
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = trimmedPath.endsWith("/v1") ? trimmedPath.slice(0, -3) || "/" : trimmedPath || "/";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

export async function readSetupInferenceRuntimeConfig(): Promise<PersistedSetupInferenceConfig> {
  try {
    const raw = await readSecret(SELFHOST_INFERENCE_CONFIG_SECRET);
    const parsed = PersistedSetupInferenceConfigSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Fall back to env-derived defaults. Self-host may not have persisted config yet,
    // and non-selfhost envs may not have a local secret store available.
  }
  return deriveConfigFromEnv();
}

export async function readSetupInferenceConfig(): Promise<SetupInferenceConfig> {
  return toPublicConfig(await readSetupInferenceRuntimeConfig());
}

function validateProviderSelection(
  provider: SetupInferenceProvider,
  endpointUrl: string,
  chatModel: string,
  embedModel: string,
): void {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw new Error("Endpoint URL must be a valid URL.");
  }

  if (provider === "local") {
    if (!isLocalOnlyHost(parsed.hostname)) {
      throw new Error("Starter local Ollama must use a loopback or host-local endpoint.");
    }
  } else if (parsed.protocol !== "https:" && !isLocalOnlyHost(parsed.hostname)) {
    throw new Error("Bring-your-own inference must use https unless the endpoint is loopback/local.");
  }

  if (!chatModel.trim()) throw new Error("Chat model is required.");
  if (!embedModel.trim()) throw new Error("Embedding model is required.");
}

/**
 * Materialize the persisted config into the live process env (the same vars @connectai/inference
 * reads) so a runtime reconfiguration takes effect without a restart. The runtime stays endpoint-first
 * (provider "byo" against the operator's OpenAI-compatible endpoint) for BOTH local Ollama and a real
 * BYO endpoint: the operator-facing local|byo choice is a wizard abstraction, not a second runtime
 * provider. For the local path we also set OLLAMA_BASE_URL so the model-readiness probe + pull driver
 * (ollama-models.ts) target the configured Ollama admin endpoint.
 */
export function materializeSetupInferenceConfig(config: PersistedSetupInferenceConfig): void {
  const apiKey = config.apiKey.trim();
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
  process.env["INFERENCE_URL"] = config.endpointUrl;
  process.env["BYO_INFERENCE_BASE_URL"] = config.endpointUrl;
  process.env["INFERENCE_MODEL"] = config.chatModel;
  process.env["BYO_CHAT_MODEL"] = config.chatModel;
  process.env["INFERENCE_EMBED_MODEL"] = config.embedModel;
  process.env["BYO_EMBED_MODEL"] = config.embedModel;
  process.env["INFERENCE_API_KEY"] = apiKey;
  process.env["BYO_INFERENCE_API_KEY"] = apiKey;
  if (config.provider === "local") {
    process.env["OLLAMA_BASE_URL"] = localOllamaAdminBaseUrl(config.endpointUrl);
  }
  resetByoProviderCacheForConfigChange();
}

export async function saveSetupInferenceConfig(
  input: SetupInferenceConfigInput,
): Promise<SetupInferenceConfig> {
  const parsed = SetupInferenceConfigInputSchema.parse(input);
  const config: PersistedSetupInferenceConfig = {
    provider: parsed.provider,
    endpointUrl: (parsed.endpointUrl?.trim() ||
      (parsed.provider === "local" ? LOCAL_STARTER_ENDPOINT_URL : "")).trim(),
    chatModel: (parsed.chatModel?.trim() ||
      (parsed.provider === "local" ? LOCAL_STARTER_CHAT_MODEL : "")).trim(),
    embedModel: (parsed.embedModel?.trim() ||
      (parsed.provider === "local" ? LOCAL_STARTER_EMBED_MODEL : "")).trim(),
    apiKey: (parsed.apiKey ?? "").trim(),
  };

  validateProviderSelection(config.provider, config.endpointUrl, config.chatModel, config.embedModel);

  const normalized: PersistedSetupInferenceConfig = {
    ...config,
    endpointUrl: normalizeUrl(config.endpointUrl),
  };

  await writeSecret(SELFHOST_INFERENCE_CONFIG_SECRET, JSON.stringify(normalized));
  materializeSetupInferenceConfig(normalized);
  return toPublicConfig(normalized);
}
