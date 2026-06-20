// Unit tests for arg parsing + the bundled-asset materialization layout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cmdToken, isManagedLegacyInstall, parseArgs, resolveInstallDir } from '../lib/cli.js'
import { materializeAssets, ASSETS_DIR } from '../lib/assets.js'
import { DEFAULT_DIR, DEFAULT_IMAGE_TAG, LEGACY_DEFAULT_DIR } from '../lib/constants.js'
import {
  composeEnv,
  extractLatestSetupToken,
  extractSetupTokenLines,
  getBootstrapStatus,
  parseBootstrapStatus,
  projectNameForDir,
} from '../lib/compose.js'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(TEST_DIR, '..')

test('defaults to the run command with default dir', () => {
  const { command, flags, dirExplicit } = parseArgs([])
  assert.equal(command, 'run')
  assert.equal(flags.dir, DEFAULT_DIR)
  assert.equal(dirExplicit, false)
})

test('parses --dir and --yes', () => {
  const { command, flags, dirExplicit } = parseArgs(['run', '--dir', '/opt/ca', '--yes'])
  assert.equal(command, 'run')
  assert.equal(flags.dir, path.resolve('/opt/ca'))
  assert.equal(flags.yes, true)
  assert.equal(dirExplicit, true)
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

test('parses --verbose for the boot console', () => {
  assert.equal(parseArgs(['run', '--verbose']).flags.verbose, true)
  assert.equal(parseArgs(['run']).flags.verbose, false)
})

test('projectNameForDir keeps the default stack stable and isolates non-default dirs', () => {
  assert.equal(projectNameForDir(DEFAULT_DIR), 'connectai-selfhost')
  const one = projectNameForDir('/tmp/connectai-selfhost-a')
  const two = projectNameForDir('/tmp/connectai-selfhost-b')
  assert.match(one, /^connectai-connectai-selfhost-a-[0-9a-f]{8}$/)
  assert.match(two, /^connectai-connectai-selfhost-b-[0-9a-f]{8}$/)
  assert.notEqual(one, two)
})

test('composeEnv exports a deterministic COMPOSE_PROJECT_NAME per dir', () => {
  const original = process.env.COMPOSE_PROJECT_NAME
  delete process.env.COMPOSE_PROJECT_NAME
  try {
    assert.equal(composeEnv(DEFAULT_DIR).COMPOSE_PROJECT_NAME, 'connectai-selfhost')
    assert.equal(
      composeEnv('/tmp/connectai-selfhost-a').COMPOSE_PROJECT_NAME,
      projectNameForDir('/tmp/connectai-selfhost-a'),
    )
  } finally {
    if (original === undefined) delete process.env.COMPOSE_PROJECT_NAME
    else process.env.COMPOSE_PROJECT_NAME = original
  }
})

test('default packaged installs target the isolated selfhost dir', () => {
  assert.equal(DEFAULT_DIR, path.join(os.homedir(), '.connectai-selfhost'))
  assert.equal(LEGACY_DEFAULT_DIR, path.join(os.homedir(), '.connectai'))
})

test('resolveInstallDir reuses a managed legacy packaged install when --dir is omitted', () => {
  const dir = LEGACY_DEFAULT_DIR
  const events = []
  const fsStub = {
    existsSync(file) {
      return (
        file === path.join(dir, 'docker-compose.selfhost.yml') ||
        file === path.join(dir, 'scripts', 'selfhost', 'up.sh')
      )
    },
    readFileSync(file) {
      if (file.endsWith('docker-compose.selfhost.yml')) {
        return 'image: ghcr.io/connectai-os/connectai-app:${CONNECTAI_IMAGE_TAG:-v0.1.1}'
      }
      if (file.endsWith(path.join('scripts', 'selfhost', 'up.sh'))) {
        return '# IMAGE-BASED / NO-SOURCE variant'
      }
      throw new Error(`unexpected read: ${file}`)
    },
  }
  assert.equal(
    resolveInstallDir(DEFAULT_DIR, {
      dirExplicit: false,
      fsImpl: fsStub,
      uiImpl: { info: (msg) => events.push(msg) },
    }),
    LEGACY_DEFAULT_DIR,
  )
  assert.deepEqual(events, [`reusing legacy packaged install at ${LEGACY_DEFAULT_DIR}.`])
  assert.equal(isManagedLegacyInstall(LEGACY_DEFAULT_DIR, fsStub), true)
})

test('resolveInstallDir does not attach to arbitrary legacy state', () => {
  const dir = LEGACY_DEFAULT_DIR
  const fsStub = {
    existsSync(file) {
      return (
        file === path.join(dir, 'docker-compose.selfhost.yml') ||
        file === path.join(dir, 'scripts', 'selfhost', 'up.sh')
      )
    },
    readFileSync(file) {
      if (file.endsWith('docker-compose.selfhost.yml')) {
        return 'name: connectai\nservices:\n  api:\n    build:\n      context: .'
      }
      if (file.endsWith(path.join('scripts', 'selfhost', 'up.sh'))) {
        return '# source checkout boot script'
      }
      throw new Error(`unexpected read: ${file}`)
    },
  }
  assert.equal(
    resolveInstallDir(DEFAULT_DIR, {
      dirExplicit: false,
      fsImpl: fsStub,
      uiImpl: { info() {} },
    }),
    DEFAULT_DIR,
  )
  assert.equal(isManagedLegacyInstall(LEGACY_DEFAULT_DIR, fsStub), false)
})

test('extractSetupTokenLines returns only setup-token log lines', () => {
  const lines = extractSetupTokenLines([
    'api-1  | booting',
    'api-1  | Self-host setup token: tok_live_123',
    'api-1  | ready',
  ].join('\n'))
  assert.deepEqual(lines, ['api-1  | Self-host setup token: tok_live_123'])
})

test('extractLatestSetupToken returns the latest bare token value', () => {
  const token = extractLatestSetupToken([
    'api-1  | booting',
    'api-1  | Self-host setup token: tok_old_123',
    'api-1  | ready',
    'api-1  | Self-host setup token: tok_live_456',
  ].join('\n'))
  assert.equal(token, 'tok_live_456')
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
      printSetupToken: () => ({ found: true, token: 'stale_tok', lines: ['api-1  | Self-host setup token: stale_tok'] }),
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
      printSetupToken: () => ({ found: true, token: 'live_tok', lines: ['api-1  | Self-host setup token: live_tok'] }),
      ui: {
        info: (msg) => output.push(['info', msg]),
        warn: (msg) => output.push(['warn', msg]),
        raw: (msg) => output.push(['raw', msg]),
      },
    },
  )
  assert.equal(code, 0)
  assert.deepEqual(output, [['raw', 'live_tok']])
})

test('materializeAssets writes the clone-free layout up.sh expects', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-assets-'))
  const written = materializeAssets(dir)
  // The exact files + relative paths the boot engine depends on.
  for (const rel of [
    'docker-compose.selfhost.yml',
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

test('bundled compose is image-based (no build: context) and pinned to the merged app tag', () => {
  const compose = fs.readFileSync(path.join(ASSETS_DIR, 'docker-compose.selfhost.yml'), 'utf8')
  const escapedTag = DEFAULT_IMAGE_TAG.replaceAll('.', '\\.')
  // No source build on any ACTIVE (non-comment) line.
  const active = compose.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  assert.ok(!active.some((l) => /^\s*build:\s*$/.test(l)), 'no build: block')
  assert.ok(!active.some((l) => /context:\s*\./.test(l)), 'no build context')
  assert.match(compose, new RegExp(`image: ghcr\\.io/connectai-os/connectai-app:\\$\\{CONNECTAI_IMAGE_TAG:-${escapedTag}\\}`))
  assert.match(compose, new RegExp(`image: ghcr\\.io/connectai-os/connectai-console:\\$\\{CONNECTAI_IMAGE_TAG:-${escapedTag}\\}`))
  assert.match(compose, /command: \["\/app\/app-entrypoint\.sh", "worker"\]/)
})

test('bundled up.sh has no source-rebuild step (image-based boot)', () => {
  const up = fs.readFileSync(path.join(ASSETS_DIR, 'scripts/selfhost/up.sh'), 'utf8')
  // No ACTIVE (non-comment) line runs a source rebuild.
  const activeLines = up.split('\n').filter((l) => !l.trimStart().startsWith('#'))
  assert.ok(!activeLines.some((l) => /up -d --build/.test(l)), 'no active rebuild step')
  assert.ok(activeLines.some((l) => /"\$\{COMPOSE\[@\]\}" pull/.test(l)), 'pulls prebuilt images')
})

test('the npm README has no GitHub links or ghcr image paths (private repo)', () => {
  const readme = fs.readFileSync(path.join(PACKAGE_ROOT, 'README.md'), 'utf8')
  assert.ok(!/github\.com/.test(readme), 'no github.com links in the npm README')
  assert.ok(!/ghcr\.io/.test(readme), 'no ghcr.io image paths in the npm README')
  assert.ok(!/GHCR/.test(readme), 'no GHCR branding in the npm README')
})

test('bundled up.sh supports the quiet boot console contract', () => {
  const up = fs.readFileSync(path.join(ASSETS_DIR, 'scripts/selfhost/up.sh'), 'utf8')
  assert.match(up, /CONNECTAI_QUIET/, 'reads the quiet-mode env')
  assert.match(up, /PHASE::/, 'emits PHASE markers for the spinner')
  // The step banners are emitted via phase(), not the chatty log() banner.
  assert.match(up, /phase "Pulling prebuilt images/)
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

test('packed tarball exposes a selfhost bin so version-pinned npx resolves the package bin', () => {
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-pack-bin-'))
  const pack = spawnSync('npm', ['pack', '--pack-destination', packDir], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
  })
  assert.equal(pack.status, 0, pack.stderr || pack.stdout)

  const tarball = pack.stdout.trim().split('\n').filter(Boolean).at(-1)
  assert.ok(tarball, 'npm pack returned a tarball name')

  const pkgJson = spawnSync('tar', ['-xOf', path.join(packDir, tarball), 'package/package.json'], {
    encoding: 'utf8',
  })
  assert.equal(pkgJson.status, 0, pkgJson.stderr || pkgJson.stdout)
  const pkg = JSON.parse(pkgJson.stdout)
  assert.equal(pkg.bin.connectai, 'bin/connectai.js')
  assert.equal(pkg.bin.selfhost, 'bin/connectai.js')

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-npx-cache-'))
  const run = spawnSync(
    'npx',
    ['-y', `@connectai/selfhost@file:${path.join(packDir, tarball)}`, 'version'],
    {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      env: { ...process.env, NPM_CONFIG_CACHE: cacheDir },
    },
  )
  assert.equal(run.status, 0, run.stderr || run.stdout)
  assert.match(run.stdout, new RegExp(`@connectai/selfhost ${pkg.version.replace(/\./g, '\\.')}`))
})

test('help text keeps the npm package name canonical and documents the pinned tag default', () => {
  const run = spawnSync('node', ['bin/connectai.js', '--help'], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr || run.stdout)
  assert.match(run.stdout, /npx @connectai\/selfhost <command> \[flags\]/)
  assert.match(run.stdout, /do not run `npx connectai`/)
  assert.match(run.stdout, new RegExp(`--tag <tag>\\s+run a specific release image tag \\(default: ${DEFAULT_IMAGE_TAG.replace('.', '\\.')}\\)`))
  assert.match(run.stdout, /--verbose\s+stream full docker output/)
})
