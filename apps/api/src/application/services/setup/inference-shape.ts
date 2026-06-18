export const LOCAL_STARTER_ENDPOINT_URL = "http://host.docker.internal:11434/v1";
export const LOCAL_STARTER_CHAT_MODEL = "qwen2.5:1.5b";
export const LOCAL_STARTER_EMBED_MODEL = "mxbai-embed-large";

export type SetupInferenceProvider = "local" | "byo";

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

export function isDefaultStarterTuple(config: {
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

export function deriveSetupInferenceProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SetupInferenceProvider {
  const endpointUrl =
    (env["INFERENCE_URL"] ?? env["BYO_INFERENCE_BASE_URL"] ?? LOCAL_STARTER_ENDPOINT_URL).trim() ||
    LOCAL_STARTER_ENDPOINT_URL;
  const chatModel =
    (env["INFERENCE_MODEL"] ?? env["BYO_CHAT_MODEL"] ?? LOCAL_STARTER_CHAT_MODEL).trim() ||
    LOCAL_STARTER_CHAT_MODEL;
  const embedModel =
    (env["INFERENCE_EMBED_MODEL"] ?? env["BYO_EMBED_MODEL"] ?? LOCAL_STARTER_EMBED_MODEL).trim() ||
    LOCAL_STARTER_EMBED_MODEL;

  return isDefaultStarterTuple({ endpointUrl, chatModel, embedModel }) ? "local" : "byo";
}
