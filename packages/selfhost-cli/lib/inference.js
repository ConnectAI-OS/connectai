// Inference mode for `connectai run` (CON-195). Local inference is OPTIONAL: an
// operator who already runs Ollama, or who wants a hosted endpoint, should not be
// forced to pull the bundled Ollama image (8+ GB) plus ~1.7 GB of models.
//
// Three modes, default `local`:
//   - local: today's behavior. The bundled Ollama service + the one-shot model-pull
//     init run (compose profile `local`). COBRAIN_INFERENCE_PROVIDER=ollama against
//     the in-compose ollama at http://ollama:11434.
//   - host:  reuse the operator's EXISTING host Ollama install + models. The bundled
//     Ollama + model-pull are SKIPPED (no image pulled); the api/loop-svc point at
//     http://host.docker.internal:11434. Provider stays `ollama`.
//   - byo:   bring-your-own hosted, OpenAI-compatible endpoint. No bundled Ollama,
//     no model-pull. COBRAIN_INFERENCE_PROVIDER=byo + the BYO_* settings.
//
// The functions here are PURE (no fs, no process): the mode parse, the compose
// profile selection, and the .env key plan. The side-effecting writer lives in
// env.js (applyInferenceEnv) so this stays unit-testable without disk/argv.
import { OLLAMA_HOST_URL, OLLAMA_COMPOSE_URL } from './constants.js'

export const INFERENCE_MODES = Object.freeze(['local', 'byo', 'host'])
export const DEFAULT_INFERENCE_MODE = 'local'

// Validate/normalize a --inference value. Returns the lowercased mode, or throws a
// caller-friendly error naming the allowed set.
export function parseInferenceMode(value) {
  const v = String(value ?? '').trim().toLowerCase()
  if (!INFERENCE_MODES.includes(v)) {
    throw new Error(
      `invalid --inference value ${JSON.stringify(value)}; expected one of: ${INFERENCE_MODES.join(', ')}`,
    )
  }
  return v
}

// The compose profiles to enable for a mode. Only `local` pulls/starts the bundled
// Ollama + model-pull (both carry `profiles: [local]`); byo/host enable nothing, so
// neither image is ever pulled. Returned as an array so the caller can spread it
// straight into the `--profile <p>` argv.
export function composeProfilesFor(mode) {
  return mode === 'local' ? ['local'] : []
}

// Whether this mode runs the bundled Ollama (drives the pull/no-pull messaging and
// the model-pull gate). Only `local` does.
export function usesBundledOllama(mode) {
  return mode === 'local'
}

// Plan the .env keys an inference mode needs. Pure: returns an ordered list of
// { key, value, reason, secret } upserts. The caller (env.js) applies them with the
// idempotent upsert and prints NAMES only (secret values are never logged).
//
// BYO_* keys are included ONLY when a value was supplied (flag or env), so a re-run
// without the flags never blanks a value the operator already put in .env.
export function planInferenceEnv(mode, byo = {}) {
  const changes = []
  const add = (key, value, reason, secret = false) =>
    changes.push({ key, value, reason, secret })

  if (mode === 'local') {
    add('COBRAIN_INFERENCE_PROVIDER', 'ollama', 'bundled local Ollama')
    add('OLLAMA_BASE_URL', OLLAMA_COMPOSE_URL, 'in-compose Ollama service')
  } else if (mode === 'host') {
    add('COBRAIN_INFERENCE_PROVIDER', 'ollama', "reuse the host's Ollama install")
    add('OLLAMA_BASE_URL', OLLAMA_HOST_URL, "host Ollama via host.docker.internal")
  } else if (mode === 'byo') {
    add('COBRAIN_INFERENCE_PROVIDER', 'byo', 'bring-your-own hosted endpoint')
    if (notBlank(byo.baseUrl))
      add('BYO_INFERENCE_BASE_URL', byo.baseUrl.trim(), 'your OpenAI-compatible base URL')
    if (notBlank(byo.apiKey))
      add('BYO_INFERENCE_API_KEY', byo.apiKey.trim(), 'your endpoint API key', true)
    if (notBlank(byo.chatModel))
      add('BYO_CHAT_MODEL', byo.chatModel.trim(), 'your chat model slug')
    if (notBlank(byo.embedModel))
      add('BYO_EMBED_MODEL', byo.embedModel.trim(), 'your 1024-dim embed model slug')
  }
  return changes
}

// True when, after a re-run, a BYO endpoint still has no base URL or key set in the
// effective .env: warn (do not fail) so the operator knows the box will not answer
// until they fill them. `getValue(key)` reads the current .env value (or undefined).
export function missingByoSettings(mode, getValue) {
  if (mode !== 'byo') return []
  const missing = []
  if (isBlank(getValue('BYO_INFERENCE_BASE_URL'))) missing.push('BYO_INFERENCE_BASE_URL')
  if (isBlank(getValue('BYO_INFERENCE_API_KEY'))) missing.push('BYO_INFERENCE_API_KEY')
  return missing
}

function notBlank(v) {
  return v !== undefined && v !== null && String(v).trim() !== ''
}
function isBlank(v) {
  if (v === undefined || v === null) return true
  const s = String(v).trim()
  return s === '' || s.startsWith('#')
}
