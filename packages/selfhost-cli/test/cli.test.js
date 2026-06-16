// Unit tests for arg parsing + the bundled-asset materialization layout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from '../lib/cli.js'
import { materializeAssets, ASSETS_DIR } from '../lib/assets.js'
import { DEFAULT_DIR, DEFAULT_CHAT_MODEL } from '../lib/constants.js'

test('defaults to the run command with default dir/model and pull on', () => {
  const { command, flags } = parseArgs([])
  assert.equal(command, 'run')
  assert.equal(flags.dir, DEFAULT_DIR)
  assert.equal(flags.model, DEFAULT_CHAT_MODEL)
  assert.equal(flags.pull, true)
})

test('parses --dir, --model, --no-pull, --yes', () => {
  const { command, flags } = parseArgs(['run', '--dir', '/opt/ca', '--model', 'qwen3.5', '--no-pull', '--yes'])
  assert.equal(command, 'run')
  assert.equal(flags.dir, path.resolve('/opt/ca'))
  assert.equal(flags.model, 'qwen3.5')
  assert.equal(flags.pull, false)
  assert.equal(flags.yes, true)
})

test('collects pass-through args for logs', () => {
  const { command, rest } = parseArgs(['logs', 'api'])
  assert.equal(command, 'logs')
  assert.deepEqual(rest, ['api'])
})

test('down -v passes the volume flag through', () => {
  const { command, rest } = parseArgs(['down', '-v'])
  assert.equal(command, 'down')
  assert.deepEqual(rest, ['-v'])
})

test('-v alone (no command) is the version command', () => {
  const { command } = parseArgs(['-v'])
  assert.equal(command, 'version')
})

test('--tag is captured for the image tag override', () => {
  const { flags } = parseArgs(['run', '--tag', '0.2.0'])
  assert.equal(flags.tag, '0.2.0')
})

test('inference defaults to local; --inference + --byo-* are captured (CON-195)', () => {
  const def = parseArgs(['run'])
  assert.equal(def.flags.inference, 'local')
  assert.deepEqual(def.flags.byo, {})

  const { flags } = parseArgs([
    'run',
    '--inference', 'byo',
    '--byo-base-url', 'https://ep.example/v1',
    '--byo-api-key', 'sk-secret',
    '--byo-chat-model', 'gpt-4o-mini',
    '--byo-embed-model', 'text-embedding-3-small',
  ])
  assert.equal(flags.inference, 'byo')
  assert.deepEqual(flags.byo, {
    baseUrl: 'https://ep.example/v1',
    apiKey: 'sk-secret',
    chatModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
  })
})

test('--inference host is captured verbatim (validated later in cmdRun)', () => {
  const { flags } = parseArgs(['run', '--inference', 'host'])
  assert.equal(flags.inference, 'host')
})

test('materializeAssets writes the clone-free layout up.sh expects', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-assets-'))
  const written = materializeAssets(dir)
  // The exact files + relative paths the boot engine depends on.
  for (const rel of [
    'docker-compose.selfhost.images.yml',
    'deploy/selfhost/.env.example',
    'scripts/selfhost/up.sh',
    'scripts/selfhost/provision-infisical.sh',
    'scripts/selfhost/check-origins.sh',
  ]) {
    assert.ok(fs.existsSync(path.join(dir, rel)), `missing ${rel}`)
    assert.ok(written.includes(rel))
  }
  // up.sh is executable.
  if (process.platform !== 'win32') {
    const mode = fs.statSync(path.join(dir, 'scripts/selfhost/up.sh')).mode & 0o777
    assert.equal(mode, 0o755)
  }
})

test('bundled compose is the CON-130 canonical images file: image-based, tag-parameterized, env-file seam', () => {
  const compose = fs.readFileSync(path.join(ASSETS_DIR, 'docker-compose.selfhost.images.yml'), 'utf8')
  // No source build on any ACTIVE (non-comment) line.
  const active = compose.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  assert.ok(!active.some((l) => /^\s*build:\s*$/.test(l)), 'no build: block')
  assert.ok(!active.some((l) => /context:\s*\./.test(l)), 'no build context')
  // The three first-party services run GHCR images at the pinned tag, default v0.1.0.
  for (const svc of ['api', 'loop-svc', 'console']) {
    assert.match(
      compose,
      new RegExp(`image: ghcr\\.io/connectai-os/connectai-${svc}:\\$\\{CONNECTAI_IMAGE_TAG:-v0\\.1\\.0\\}`),
    )
  }
  // The no-source env-file seam the CLI drives + the first-class model-pull service.
  assert.match(compose, /\$\{CONNECTAI_ENV_FILE:-deploy\/selfhost\/\.env\}/)
  assert.match(compose, /^\s*model-pull:/m)
})

test('bundled up.sh drives the images compose: no rebuild, pulls, sets the env-file/tag seam', () => {
  const up = fs.readFileSync(path.join(ASSETS_DIR, 'scripts/selfhost/up.sh'), 'utf8')
  const activeLines = up.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  assert.ok(!activeLines.some((l) => /up -d --build/.test(l)), 'no active rebuild step')
  // The pull is scoped by progress + profile args (CON-195) but still drives COMPOSE.
  assert.ok(
    activeLines.some((l) => /"\$\{COMPOSE\[@\]\}".*\bpull\b/.test(l)),
    'pulls prebuilt images',
  )
  assert.ok(activeLines.some((l) => /docker-compose\.selfhost\.images\.yml/.test(l)), 'targets the images compose')
  assert.ok(activeLines.some((l) => /export CONNECTAI_ENV_FILE/.test(l)), 'exports the env-file seam')
  // --no-pull subset path exists.
  assert.ok(activeLines.some((l) => /SELFHOST_NO_PULL/.test(l)), 'honors --no-pull subset')
})
