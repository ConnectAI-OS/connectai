// Unit tests for arg parsing + the bundled-asset materialization layout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cmdToken, parseArgs } from '../lib/cli.js'
import { materializeAssets, ASSETS_DIR } from '../lib/assets.js'
import { DEFAULT_DIR, DEFAULT_CHAT_MODEL } from '../lib/constants.js'
import {
  extractSetupTokenLines,
  getBootstrapStatus,
  parseBootstrapStatus,
} from '../lib/compose.js'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(TEST_DIR, '..')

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

test('inference config defaults empty; generic endpoint flags are captured (CON-195)', () => {
  const def = parseArgs(['run'])
  assert.deepEqual(def.flags.inference, {})

  const { flags } = parseArgs([
    'run',
    '--inference-url', 'https://ep.example/v1',
    '--inference-api-key', 'sk-secret',
    '--inference-chat-model', 'gpt-4o-mini',
    '--inference-embed-model', 'text-embedding-3-small',
  ])
  assert.deepEqual(flags.inference, {
    endpoint: 'https://ep.example/v1',
    apiKey: 'sk-secret',
    chatModel: 'gpt-4o-mini',
    embedModel: 'text-embedding-3-small',
  })
})

test('legacy inference flags map into the generic endpoint config', () => {
  assert.equal(parseArgs(['run', '--inference', 'host']).flags.inference.endpoint, undefined)
  assert.equal(
    parseArgs(['run', '--byo-base-url', 'https://ep.example/v1']).flags.inference.endpoint,
    'https://ep.example/v1',
  )
  assert.equal(
    parseArgs(['run', '--byo-api-key', 'sk-secret']).flags.inference.apiKey,
    'sk-secret',
  )
})

test('extractSetupTokenLines returns only setup-token log lines', () => {
  const lines = extractSetupTokenLines([
    'api-1  | booting',
    'api-1  | Self-host setup token: tok_live_123',
    'api-1  | ready',
  ].join('\n'))
  assert.deepEqual(lines, ['api-1  | Self-host setup token: tok_live_123'])
})

test('parseBootstrapStatus recognizes configured true/false and ignores garbage', () => {
  assert.deepEqual(parseBootstrapStatus('{"configured":true,"authMode":"local"}'), {
    known: true,
    configured: true,
  })
  assert.deepEqual(parseBootstrapStatus('{"ok":true,"data":{"configured":true,"authMode":"local"}}'), {
    known: true,
    configured: true,
  })
  assert.deepEqual(parseBootstrapStatus('{"configured":false}'), {
    known: true,
    configured: false,
  })
  assert.deepEqual(parseBootstrapStatus('{"ok":true,"data":{"configured":false}}'), {
    known: true,
    configured: false,
  })
  assert.deepEqual(parseBootstrapStatus('not-json'), {
    known: false,
    configured: false,
  })
})

test('getBootstrapStatus reads the live bootstrap latch from the api', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    text: async () => '{"ok":true,"data":{"configured":true,"authMode":"local"}}',
  })
  try {
    assert.deepEqual(await getBootstrapStatus('http://example.test/bootstrap/status'), {
      reachable: true,
      known: true,
      configured: true,
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('cmdToken suppresses stale log tokens after bootstrap completes', async () => {
  const output = []
  const code = await cmdToken(
    { dir: '/tmp/connectai' },
    {
      getBootstrapStatus: async () => ({ reachable: true, known: true, configured: true }),
      printSetupToken: () => ({ found: true, lines: ['api-1  | Self-host setup token: stale_tok'] }),
      ui: {
        info: (msg) => output.push(['info', msg]),
        warn: (msg) => output.push(['warn', msg]),
        raw: (msg) => output.push(['raw', msg]),
      },
    },
  )
  assert.equal(code, 0)
  assert.deepEqual(output, [
    ['info', 'this self-host instance is already configured; no setup token is available.'],
    ['info', 'Open the console login instead.'],
  ])
})

test('cmdToken still prints the setup token while bootstrap is open', async () => {
  const output = []
  const code = await cmdToken(
    { dir: '/tmp/connectai' },
    {
      getBootstrapStatus: async () => ({ reachable: true, known: true, configured: false }),
      printSetupToken: () => ({ found: true, lines: ['api-1  | Self-host setup token: live_tok'] }),
      ui: {
        info: (msg) => output.push(['info', msg]),
        warn: (msg) => output.push(['warn', msg]),
        raw: (msg) => output.push(['raw', msg]),
      },
    },
  )
  assert.equal(code, 0)
  assert.deepEqual(output, [['raw', 'api-1  | Self-host setup token: live_tok']])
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

test('bundled compose is the canonical images file: merged backend image, tag-parameterized, env-file seam', () => {
  const compose = fs.readFileSync(path.join(ASSETS_DIR, 'docker-compose.selfhost.images.yml'), 'utf8')
  // No source build on any ACTIVE (non-comment) line.
  const active = compose.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  assert.ok(!active.some((l) => /^\s*build:\s*$/.test(l)), 'no build: block')
  assert.ok(!active.some((l) => /context:\s*\./.test(l)), 'no build context')
  // The two backend services share one merged app image; the console keeps its own.
  assert.match(
    compose,
    /image: ghcr\.io\/connectai-os\/connectai-app:\$\{CONNECTAI_IMAGE_TAG:-v0\.1\.1\}/,
  )
  assert.match(
    compose,
    /image: ghcr\.io\/connectai-os\/connectai-console:\$\{CONNECTAI_IMAGE_TAG:-v0\.1\.1\}/,
  )
  assert.match(compose, /command: \["\/app\/app-entrypoint\.sh", "worker"\]/)
  // The no-source env-file seam the CLI drives, with no bundled Ollama service.
  assert.match(compose, /\$\{CONNECTAI_ENV_FILE:-deploy\/selfhost\/\.env\}/)
  assert.doesNotMatch(compose, /^\s*model-pull:/m)
  assert.doesNotMatch(compose, /^\s*ollama:/m)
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

test('packed tarball preserves the bootstrap envelope parser', () => {
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-pack-'))
  const pack = spawnSync('npm', ['pack', '--pack-destination', packDir], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
  })
  assert.equal(pack.status, 0, pack.stderr || pack.stdout)

  const tarball = pack.stdout.trim().split('\n').filter(Boolean).at(-1)
  assert.ok(tarball, 'npm pack returned a tarball name')

  const compose = spawnSync('tar', ['-xOf', path.join(packDir, tarball), 'package/lib/compose.js'], {
    encoding: 'utf8',
  })
  assert.equal(compose.status, 0, compose.stderr || compose.stdout)
  assert.match(compose.stdout, /parsed\?\.data\?\.configured/)
})
