// Inference config for `connectai run` (CON-195). The installer surface is
// endpoint-first: the operator points the stack at an inference URL, and the CLI
// derives the runtime provider wiring beneath that.
//
// Rules:
//   - no API key => treat the endpoint as Ollama (`OLLAMA_BASE_URL`)
//   - API key present => treat the endpoint as a hosted OpenAI-compatible provider
//     (`BYO_INFERENCE_*`)
//   - no endpoint supplied => seed the default external Ollama URL
//
// The functions here are PURE (no fs, no process): config normalization, provider
// derivation, and env-key planning. The side-effecting writer lives in env.js so
// this stays unit-testable without disk/argv.
import { DEFAULT_OLLAMA_URL } from './constants.js'

export const DEFAULT_INFERENCE_KIND = 'ollama'

export function resolveInferenceConfig(raw = {}) {
  const endpoint = normalize(raw.endpoint)
  const apiKey = normalize(raw.apiKey)
  const chatModel = normalize(raw.chatModel)
  const embedModel = normalize(raw.embedModel)
  const kind = apiKey ? 'byo' : 'ollama'
  return {
    kind,
    endpoint: endpoint ?? (kind === 'ollama' ? DEFAULT_OLLAMA_URL : undefined),
    apiKey,
    chatModel,
    embedModel,
  }
}

// Plan the .env keys the effective inference config needs. Pure: returns an ordered
// list of { key, value, reason, secret } upserts. The caller (env.js) applies them
// with the idempotent upsert and prints NAMES only (secret values are never logged).
//
// Hosted keys are included ONLY when a value was supplied, so a re-run without the
// flags never blanks a value the operator already put in .env.
export function planInferenceEnv(raw = {}) {
  const inference = resolveInferenceConfig(raw)
  const changes = []
  const add = (key, value, reason, secret = false) =>
    changes.push({ key, value, reason, secret })

  if (inference.kind === 'ollama') {
    add('COBRAIN_INFERENCE_PROVIDER', 'ollama', 'operator-managed Ollama endpoint')
    add('OLLAMA_BASE_URL', inference.endpoint ?? DEFAULT_OLLAMA_URL, 'external inference URL')
    if (inference.chatModel) add('OLLAMA_MODEL', inference.chatModel, 'your chat model slug')
  } else {
    add('COBRAIN_INFERENCE_PROVIDER', 'byo', 'hosted OpenAI-compatible endpoint')
    if (inference.endpoint)
      add('BYO_INFERENCE_BASE_URL', inference.endpoint, 'your inference base URL')
    if (inference.apiKey)
      add('BYO_INFERENCE_API_KEY', inference.apiKey, 'your endpoint API key', true)
    if (inference.chatModel) add('BYO_CHAT_MODEL', inference.chatModel, 'your chat model slug')
    if (inference.embedModel)
      add('BYO_EMBED_MODEL', inference.embedModel, 'your 1024-dim embed model slug')
  }
  return changes
}

// True when, after a re-run, a hosted endpoint still has no base URL or key set in
// the effective .env: warn (do not fail) so the operator knows the box will not
// answer until they fill them. `getValue(key)` reads the current .env value.
export function missingHostedSettings(raw, getValue) {
  const inference = resolveInferenceConfig(raw)
  if (inference.kind !== 'byo') return []
  const missing = []
  if (isBlank(getValue('BYO_INFERENCE_BASE_URL'))) missing.push('BYO_INFERENCE_BASE_URL')
  if (isBlank(getValue('BYO_INFERENCE_API_KEY'))) missing.push('BYO_INFERENCE_API_KEY')
  return missing
}

function normalize(v) {
  if (v === undefined || v === null) return undefined
  const s = String(v).trim()
  return s === '' ? undefined : s
}

function isBlank(v) {
  if (v === undefined || v === null) return true
  const s = String(v).trim()
  return s === '' || s.startsWith('#')
}
