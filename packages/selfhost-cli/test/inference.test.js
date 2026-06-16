// CON-195: endpoint-first inference config. Tests the pure endpoint/env planner,
// the .env writer (provider derivation + idempotency + never-blank-hosted), and
// asserts the compose + up.sh wiring that keep Ollama out of the installer entirely.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_INFERENCE_KIND,
  resolveInferenceConfig,
  planInferenceEnv,
  missingHostedSettings,
} from '../lib/inference.js'
import { applyInferenceEnv, getEnvValue } from '../lib/env.js'
import { materializeAssets, ASSETS_DIR } from '../lib/assets.js'

// --- pure: endpoint resolution ----------------------------------------------

test('default inference kind is ollama, seeded with the external default URL', () => {
  const cfg = resolveInferenceConfig()
  assert.equal(DEFAULT_INFERENCE_KIND, 'ollama')
  assert.equal(cfg.kind, 'ollama')
  assert.equal(cfg.endpoint, 'http://host.docker.internal:11434')
})

test('an API key flips the endpoint into hosted/BYO mode', () => {
  const cfg = resolveInferenceConfig({
    endpoint: 'https://ep.example/v1',
    apiKey: 'sk-secret',
    chatModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
  })
  assert.deepEqual(cfg, {
    kind: 'byo',
    endpoint: 'https://ep.example/v1',
    apiKey: 'sk-secret',
    chatModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
  })
})

// --- pure: planInferenceEnv -------------------------------------------------

test('ollama plan points OLLAMA_BASE_URL at the external default URL', () => {
  const plan = planInferenceEnv({})
  const map = Object.fromEntries(plan.map((c) => [c.key, c.value]))
  assert.equal(map.COBRAIN_INFERENCE_PROVIDER, 'ollama')
  assert.equal(map.OLLAMA_BASE_URL, 'http://host.docker.internal:11434')
})

test('hosted plan sets provider=byo and only the hosted keys that were supplied', () => {
  const bare = planInferenceEnv({ apiKey: 'sk-secret' })
  const bareKeys = bare.map((c) => c.key)
  assert.deepEqual(bareKeys, ['COBRAIN_INFERENCE_PROVIDER', 'BYO_INFERENCE_API_KEY'])

  const full = planInferenceEnv({
    endpoint: 'https://ep.example/v1',
    apiKey: 'sk-secret',
    chatModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
  })
  const map = Object.fromEntries(full.map((c) => [c.key, c.value]))
  assert.equal(map.COBRAIN_INFERENCE_PROVIDER, 'byo')
  assert.equal(map.BYO_INFERENCE_BASE_URL, 'https://ep.example/v1')
  assert.equal(map.BYO_INFERENCE_API_KEY, 'sk-secret')
  assert.equal(map.BYO_CHAT_MODEL, 'gpt-4o-mini')
  assert.equal(map.BYO_EMBED_MODEL, 'text-embedding-3-small')
  assert.equal(full.find((c) => c.key === 'BYO_INFERENCE_API_KEY').secret, true)
})

test('blank hosted values are ignored (never written as empty)', () => {
  const plan = planInferenceEnv({ endpoint: '   ', apiKey: '' })
  assert.deepEqual(plan.map((c) => c.key), ['COBRAIN_INFERENCE_PROVIDER', 'OLLAMA_BASE_URL'])
})

test('missingHostedSettings flags absent base url + key only in hosted mode', () => {
  assert.deepEqual(missingHostedSettings({}, () => undefined), [])
  assert.deepEqual(
    missingHostedSettings({ apiKey: 'sk-secret' }, () => undefined),
    ['BYO_INFERENCE_BASE_URL', 'BYO_INFERENCE_API_KEY'],
  )
  const get = (k) => (k === 'BYO_INFERENCE_BASE_URL' ? 'https://e/v1' : undefined)
  assert.deepEqual(
    missingHostedSettings({ endpoint: 'https://e/v1', apiKey: 'sk-secret' }, get),
    ['BYO_INFERENCE_API_KEY'],
  )
})

// --- side-effecting: applyInferenceEnv --------------------------------------

function freshEnvDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-inf-'))
  materializeAssets(dir)
  const envDir = path.join(dir, 'deploy', 'selfhost')
  fs.copyFileSync(path.join(envDir, '.env.example'), path.join(envDir, '.env'))
  return dir
}

test('applyInferenceEnv switches the example default (ollama) to hosted when a key is present', () => {
  const dir = freshEnvDir()
  const res = applyInferenceEnv(dir, { endpoint: 'https://e/v1', apiKey: 'sk-1' })
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'COBRAIN_INFERENCE_PROVIDER'), 'byo')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_BASE_URL'), 'https://e/v1')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_API_KEY'), 'sk-1')
  assert.equal(res.kind, 'byo')
  assert.ok(res.changedKeys.includes('COBRAIN_INFERENCE_PROVIDER'))
  assert.deepEqual(res.missingHosted, [])
})

test('applyInferenceEnv ollama seeds the external default URL', () => {
  const dir = freshEnvDir()
  const res = applyInferenceEnv(dir, {})
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'COBRAIN_INFERENCE_PROVIDER'), 'ollama')
  assert.equal(getEnvValue(text, 'OLLAMA_BASE_URL'), 'http://host.docker.internal:11434')
  assert.equal(res.kind, 'ollama')
})

test('applyInferenceEnv ollama preserves an operator-supplied OLLAMA_BASE_URL', () => {
  const dir = freshEnvDir()
  const envPath = path.join(dir, 'deploy/selfhost/.env')
  const custom = 'http://ollama.internal:11434'
  fs.writeFileSync(
    envPath,
    upsertOllamaBaseUrl(fs.readFileSync(envPath, 'utf8'), custom),
    'utf8',
  )
  const res = applyInferenceEnv(dir, {})
  const text = fs.readFileSync(envPath, 'utf8')
  assert.equal(getEnvValue(text, 'OLLAMA_BASE_URL'), custom)
  assert.ok(!res.changedKeys.includes('OLLAMA_BASE_URL'))
})

test('a re-run without the hosted flags never blanks an already-set key', () => {
  const dir = freshEnvDir()
  applyInferenceEnv(dir, { endpoint: 'https://e/v1', apiKey: 'sk-keep' })
  const res = applyInferenceEnv(dir, { apiKey: 'sk-keep' })
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_API_KEY'), 'sk-keep')
  assert.deepEqual(res.missingHosted, [])
})

test('hosted inference with no endpoint reports missingHosted so the operator is warned', () => {
  const dir = freshEnvDir()
  const res = applyInferenceEnv(dir, { apiKey: 'sk-secret' })
  assert.deepEqual(res.missingHosted, ['BYO_INFERENCE_BASE_URL'])
})

// --- compose: no Ollama dependency, host-gateway seam -----------------------

test('images compose ships no bundled Ollama dependency and keeps host-gateway seam', () => {
  const compose = fs.readFileSync(
    path.join(ASSETS_DIR, 'docker-compose.selfhost.images.yml'),
    'utf8',
  )
  assert.doesNotMatch(compose, /^\s*ollama:/m)
  assert.doesNotMatch(compose, /^\s*model-pull:/m)
  const hostGateway = (compose.match(/host\.docker\.internal:host-gateway/g) || []).length
  assert.ok(hostGateway >= 2, 'extra_hosts on api + loop-svc')
})

// --- up.sh: progress, no-pull subset ---------------------------------------

test('bundled up.sh forces plain progress and --no-pull starts no ollama', () => {
  const up = fs.readFileSync(
    path.join(ASSETS_DIR, 'scripts/selfhost/up.sh'),
    'utf8',
  )
  assert.match(up, /PROGRESS_ARGS=\(--progress plain\)/)
  assert.match(up, /"\$\{COMPOSE\[@\]\}" "\$\{PROGRESS_ARGS\[@\]\}" pull/)
  const noPullLine = up
    .split('\n')
    .find((l) => /up -d db api console$/.test(l.trim()))
  assert.ok(noPullLine, 'no-pull brings up db api console')
  assert.ok(!/up -d db api console ollama/.test(up), 'no-pull must not start ollama')
  assert.doesNotMatch(up, /model-pull/)
})

function upsertOllamaBaseUrl(text, value) {
  if (/^OLLAMA_BASE_URL=/m.test(text)) {
    return text.replace(/^OLLAMA_BASE_URL=.*$/m, `OLLAMA_BASE_URL=${value}`)
  }
  return `${text.replace(/\n*$/, '\n')}OLLAMA_BASE_URL=${value}\n`
}
