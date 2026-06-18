import { z } from "zod";
import { readSecret, writeSecret } from "@connectai/vault";
import { resetByoProviderCacheForConfigChange } from "@connectai/inference";

export const SELFHOST_INFERENCE_CONFIG_SECRET = "selfhost_inference_config";
export const LOCAL_STARTER_ENDPOINT_URL = "http://host.docker.internal:11434/v1";
export const LOCAL_STARTER_CHAT_MODEL = "qwen2.5:1.5b";
export const LOCAL_STARTER_EMBED_MODEL = "mxbai-embed-large";

export type SetupInferenceProvider = "local" | "byo";

export interface SetupInferenceConfig {
  provider: SetupInferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
  apiKeyConfigured: boolean;
  isDefaultStarterEndpoint: boolean;
}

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
    (process.env["INFERENCE_EMBED_MODEL"] ??
      process.env["BYO_EMBED_MODEL"] ??
      LOCAL_STARTER_EMBED_MODEL).trim() || LOCAL_STARTER_EMBED_MODEL;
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
