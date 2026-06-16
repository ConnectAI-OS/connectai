// CON-195: optional inference. Tests the pure mode/profile/env planner, the .env
// writer (provider switch + idempotency + never-blank-BYO), and asserts the compose
// profile selection + up.sh wiring that make byo/host pull ZERO Ollama image.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  INFERENCE_MODES,
  DEFAULT_INFERENCE_MODE,
  parseInferenceMode,
  composeProfilesFor,
  usesBundledOllama,
  planInferenceEnv,
  missingByoSettings,
} from '../lib/inference.js'
import { applyInferenceEnv, getEnvValue } from '../lib/env.js'
import { materializeAssets, ASSETS_DIR } from '../lib/assets.js'

// --- pure: parse / profile / bundled-ollama ---------------------------------

test('default mode is local and the set is {local,byo,host}', () => {
  assert.equal(DEFAULT_INFERENCE_MODE, 'local')
  assert.deepEqual([...INFERENCE_MODES].sort(), ['byo', 'host', 'local'])
})

test('parseInferenceMode normalizes case and rejects unknowns', () => {
  assert.equal(parseInferenceMode('LOCAL'), 'local')
  assert.equal(parseInferenceMode(' host '), 'host')
  assert.throws(() => parseInferenceMode('gpu'), /invalid --inference/)
  assert.throws(() => parseInferenceMode(undefined), /invalid --inference/)
})

test('only local enables the compose `local` profile and the bundled Ollama', () => {
  assert.deepEqual(composeProfilesFor('local'), ['local'])
  assert.deepEqual(composeProfilesFor('byo'), [])
  assert.deepEqual(composeProfilesFor('host'), [])
  assert.equal(usesBundledOllama('local'), true)
  assert.equal(usesBundledOllama('byo'), false)
  assert.equal(usesBundledOllama('host'), false)
})

// --- pure: planInferenceEnv -------------------------------------------------

test('local plan points at the in-compose Ollama', () => {
  const plan = planInferenceEnv('local')
  const map = Object.fromEntries(plan.map((c) => [c.key, c.value]))
  assert.equal(map.COBRAIN_INFERENCE_PROVIDER, 'ollama')
  assert.equal(map.OLLAMA_BASE_URL, 'http://ollama:11434')
})

test('host plan keeps the ollama provider but points at host.docker.internal', () => {
  const plan = planInferenceEnv('host')
  const map = Object.fromEntries(plan.map((c) => [c.key, c.value]))
  assert.equal(map.COBRAIN_INFERENCE_PROVIDER, 'ollama')
  assert.equal(map.OLLAMA_BASE_URL, 'http://host.docker.internal:11434')
})

test('byo plan sets provider=byo and only the BYO_* keys that were supplied', () => {
  const bare = planInferenceEnv('byo')
  assert.deepEqual(bare.map((c) => c.key), ['COBRAIN_INFERENCE_PROVIDER'])
  assert.equal(bare[0].value, 'byo')

  const full = planInferenceEnv('byo', {
    baseUrl: 'https://ep.example/v1',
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
  // The API key is flagged secret so callers print the NAME only.
  assert.equal(full.find((c) => c.key === 'BYO_INFERENCE_API_KEY').secret, true)
})

test('blank BYO values are ignored (never written as empty)', () => {
  const plan = planInferenceEnv('byo', { baseUrl: '   ', apiKey: '' })
  assert.deepEqual(plan.map((c) => c.key), ['COBRAIN_INFERENCE_PROVIDER'])
})

test('missingByoSettings flags absent base url + key only in byo mode', () => {
  assert.deepEqual(missingByoSettings('local', () => undefined), [])
  assert.deepEqual(
    missingByoSettings('byo', () => undefined),
    ['BYO_INFERENCE_BASE_URL', 'BYO_INFERENCE_API_KEY'],
  )
  const get = (k) => (k === 'BYO_INFERENCE_BASE_URL' ? 'https://e/v1' : undefined)
  assert.deepEqual(missingByoSettings('byo', get), ['BYO_INFERENCE_API_KEY'])
})

// --- side-effecting: applyInferenceEnv --------------------------------------

function freshEnvDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-inf-'))
  materializeAssets(dir)
  const envDir = path.join(dir, 'deploy', 'selfhost')
  fs.copyFileSync(path.join(envDir, '.env.example'), path.join(envDir, '.env'))
  return dir
}

test('applyInferenceEnv switches the example default (ollama) to byo', () => {
  const dir = freshEnvDir()
  const res = applyInferenceEnv(dir, 'byo', { baseUrl: 'https://e/v1', apiKey: 'sk-1' })
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'COBRAIN_INFERENCE_PROVIDER'), 'byo')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_BASE_URL'), 'https://e/v1')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_API_KEY'), 'sk-1')
  assert.ok(res.changedKeys.includes('COBRAIN_INFERENCE_PROVIDER'))
  assert.deepEqual(res.missingByo, [])
})

test('applyInferenceEnv host rewrites OLLAMA_BASE_URL to host.docker.internal', () => {
  const dir = freshEnvDir()
  applyInferenceEnv(dir, 'host')
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'COBRAIN_INFERENCE_PROVIDER'), 'ollama')
  assert.equal(getEnvValue(text, 'OLLAMA_BASE_URL'), 'http://host.docker.internal:11434')
})

test('a re-run without the BYO flags never blanks an already-set key', () => {
  const dir = freshEnvDir()
  applyInferenceEnv(dir, 'byo', { baseUrl: 'https://e/v1', apiKey: 'sk-keep' })
  // Second run (e.g. just `--inference byo` again, flags omitted): key preserved.
  const res = applyInferenceEnv(dir, 'byo', {})
  const text = fs.readFileSync(path.join(dir, 'deploy/selfhost/.env'), 'utf8')
  assert.equal(getEnvValue(text, 'BYO_INFERENCE_API_KEY'), 'sk-keep')
  assert.deepEqual(res.missingByo, [])
})

test('byo with no endpoint reports missingByo so the operator is warned', () => {
  const dir = freshEnvDir()
  const res = applyInferenceEnv(dir, 'byo', {})
  assert.deepEqual(res.missingByo, ['BYO_INFERENCE_BASE_URL', 'BYO_INFERENCE_API_KEY'])
})

// --- compose: profiles, gate, extra_hosts -----------------------------------

test('images compose profiles ollama + model-pull and softens the gate (CON-195)', () => {
  const compose = fs.readFileSync(
    path.join(ASSETS_DIR, 'docker-compose.selfhost.images.yml'),
    'utf8',
  )
  // ollama + model-pull both carry the local profile.
  assert.match(compose, /ollama:[\s\S]*?profiles:\s*\["local"\]/)
  assert.match(compose, /model-pull:[\s\S]*?profiles:\s*\["local"\]/)
  // The loop-svc model-pull gate is now required:false (applies only under local).
  assert.match(
    compose,
    /model-pull:\s*\n\s*condition: service_completed_successfully\s*\n\s*required: false/,
  )
  // host.docker.internal is reachable for --inference host on Linux.
  const hostGateway = (compose.match(/host\.docker\.internal:host-gateway/g) || []).length
  assert.ok(hostGateway >= 2, 'extra_hosts on api + loop-svc')
})

test('source compose profiles the bundled ollama (CON-195)', () => {
  const compose = fs.readFileSync(
    path.join(ASSETS_DIR, '..', '..', '..', 'docker-compose.selfhost.yml'),
    'utf8',
  )
  assert.match(compose, /ollama:[\s\S]*?profiles:\s*\["local"\]/)
  assert.match(compose, /host\.docker\.internal:host-gateway/)
})

// --- up.sh: profile selection, progress, no-pull excludes ollama -------------

test('bundled up.sh selects the local profile, forces plain progress, and --no-pull starts no ollama', () => {
  const up = fs.readFileSync(
    path.join(ASSETS_DIR, 'scripts/selfhost/up.sh'),
    'utf8',
  )
  // Honors SELFHOST_INFERENCE and builds the profile args only for local.
  assert.match(up, /SELFHOST_INFERENCE="\$\{SELFHOST_INFERENCE:-local\}"/)
  assert.match(up, /PROFILE_ARGS=\(--profile local\)/)
  // Clean captured output.
  assert.match(up, /PROGRESS_ARGS=\(--progress plain\)/)
  assert.match(up, /"\$\{COMPOSE\[@\]\}" "\$\{PROGRESS_ARGS\[@\]\}" "\$\{PROFILE_ARGS\[@\]\}" pull/)
  // --no-pull subset no longer starts the ollama container.
  const noPullLine = up
    .split('\n')
    .find((l) => /up -d db api console$/.test(l.trim()))
  assert.ok(noPullLine, 'no-pull brings up db api console')
  assert.ok(!/up -d db api console ollama/.test(up), 'no-pull must not start ollama')
})
