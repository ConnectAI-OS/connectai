import {
  BYO_EMBED_MODEL,
  BYO_HOSTED_MODEL,
  OLLAMA_EMBED_MODEL,
  OLLAMA_LOCAL_MODEL,
} from "@connectai/inference";

const LOCAL_ENDPOINT_DEFAULT = "http://host.docker.internal:11434/v1";
const COBRAIN_INFERENCE_PROVIDER = "COBRAIN_INFERENCE_PROVIDER";
const OLLAMA_BASE_URL = "OLLAMA_BASE_URL";
const BYO_INFERENCE_BASE_URL = "BYO_INFERENCE_BASE_URL";
const BYO_INFERENCE_API_KEY = "BYO_INFERENCE_API_KEY";
const BYO_CHAT_MODEL = "BYO_CHAT_MODEL";
const BYO_EMBED_MODEL_ENV = "BYO_EMBED_MODEL";

export type SetupInferenceProvider = "local" | "byo";

export interface SetupInferenceConfig {
  provider: SetupInferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
  apiKeyConfigured: boolean;
  isDefaultStarterEndpoint: boolean;
}

export interface SetupInferenceRuntimeConfig {
  provider: SetupInferenceProvider;
  endpointUrl: string;
  chatModel: string;
  embedModel: string;
}

export interface SetupInferenceConfigInput {
  provider: SetupInferenceProvider;
  endpointUrl?: string;
  chatModel?: string;
  embedModel?: string;
  apiKey?: string;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
}

function requireUrl(raw: string, provider: SetupInferenceProvider): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Inference endpoint must be a valid URL.");
  }
  if (provider === "byo" && url.protocol !== "https:" && !isLoopbackHost(url.hostname)) {
    throw new Error("BYO inference endpoints must use https unless they are loopback.");
  }
  return url.toString().replace(/\/$/, "");
}

export function localOllamaAdminBaseUrl(endpointUrl: string): string {
  const url = new URL(endpointUrl);
  if (url.pathname === "/v1") url.pathname = "/";
  return url.toString().replace(/\/$/, "");
}

export async function readSetupInferenceRuntimeConfig(): Promise<SetupInferenceRuntimeConfig> {
  const hasByoEndpoint = (process.env[BYO_INFERENCE_BASE_URL] ?? "").trim().length > 0;
  const provider = process.env[COBRAIN_INFERENCE_PROVIDER] === "byo" && hasByoEndpoint ? "byo" : "local";
  if (provider === "byo") {
    return {
      provider,
      endpointUrl: (process.env[BYO_INFERENCE_BASE_URL] ?? "").trim(),
      chatModel: process.env[BYO_CHAT_MODEL] ?? BYO_HOSTED_MODEL.modelId,
      embedModel: process.env[BYO_EMBED_MODEL_ENV] ?? BYO_EMBED_MODEL.modelId,
    };
  }
  const adminBase = (process.env[OLLAMA_BASE_URL] ?? localOllamaAdminBaseUrl(LOCAL_ENDPOINT_DEFAULT)).trim();
  process.env[OLLAMA_BASE_URL] = adminBase;
  return {
    provider,
    endpointUrl: `${adminBase.replace(/\/$/, "")}/v1`,
    chatModel: OLLAMA_LOCAL_MODEL.modelId,
    embedModel: OLLAMA_EMBED_MODEL.modelId,
  };
}

export async function readSetupInferenceConfig(): Promise<SetupInferenceConfig> {
  const runtime = await readSetupInferenceRuntimeConfig();
  return {
    ...runtime,
    apiKeyConfigured:
      runtime.provider === "byo" && (process.env[BYO_INFERENCE_API_KEY] ?? "").trim().length > 0,
    isDefaultStarterEndpoint:
      runtime.provider === "local" && runtime.endpointUrl === LOCAL_ENDPOINT_DEFAULT,
  };
}

export async function saveSetupInferenceConfig(
  input: SetupInferenceConfigInput,
): Promise<SetupInferenceConfig> {
  const endpointUrl = requireUrl(
    (input.endpointUrl ?? (input.provider === "local" ? LOCAL_ENDPOINT_DEFAULT : "")).trim(),
    input.provider,
  );
  if (input.provider === "local") {
    process.env[COBRAIN_INFERENCE_PROVIDER] = "ollama";
    process.env[OLLAMA_BASE_URL] = localOllamaAdminBaseUrl(endpointUrl);
  } else {
    process.env[COBRAIN_INFERENCE_PROVIDER] = "byo";
    process.env[BYO_INFERENCE_BASE_URL] = endpointUrl;
    process.env[BYO_CHAT_MODEL] = (input.chatModel ?? BYO_HOSTED_MODEL.modelId).trim();
    process.env[BYO_EMBED_MODEL_ENV] = (input.embedModel ?? BYO_EMBED_MODEL.modelId).trim();
    if (input.apiKey !== undefined) process.env[BYO_INFERENCE_API_KEY] = input.apiKey;
  }
  return readSetupInferenceConfig();
}
