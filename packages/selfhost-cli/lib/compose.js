// Helpers for invoking `docker compose` against the materialized stack, and the
// thin pass-through sub-commands (down, logs, token). Centralizes the mandatory
// `--env-file <dir>/deploy/selfhost/.env -f <dir>/docker-compose.selfhost.yml`
// argv so an operator never types raw compose.
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { BOOTSTRAP_STATUS_URL, DEFAULT_DIR, DEFAULT_IMAGE_TAG } from './constants.js'

export function composeFile(dir) {
  return path.join(dir, 'docker-compose.selfhost.yml')
}
export function envFile(dir) {
  return path.join(dir, 'deploy', 'selfhost', '.env')
}

// The base `docker compose ...` argv (without the trailing sub-command).
export function composeArgs(dir) {
  return ['compose', '--env-file', envFile(dir), '-f', composeFile(dir)]
}

function sanitizeProjectSegment(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function projectNameForDir(dir) {
  const resolved = path.resolve(dir)
  if (resolved === path.resolve(DEFAULT_DIR)) return 'connectai-selfhost'

  const suffix = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 8)
  const label = sanitizeProjectSegment(path.basename(resolved)) || 'stack'
  return `connectai-${label}-${suffix}`.slice(0, 63)
}

// The env passed to every compose call: the parent env plus the pinned image tag
// (so the bundled compose resolves ghcr.io/...:${CONNECTAI_IMAGE_TAG}). Respects an
// operator-set CONNECTAI_IMAGE_TAG override.
export function composeEnv(dir) {
  return {
    ...process.env,
    CONNECTAI_IMAGE_TAG: process.env.CONNECTAI_IMAGE_TAG || DEFAULT_IMAGE_TAG,
    COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME || projectNameForDir(dir),
  }
}

// Run docker compose with inherited stdio (the operator sees live output). Resolves
// to the exit code; never throws on a non-zero exit (callers decide).
export function runCompose(dir, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn('docker', [...composeArgs(dir), ...args], {
      stdio: 'inherit',
      env: composeEnv(dir),
      ...opts,
    })
    child.on('error', () => resolve(127))
    child.on('exit', (code) => resolve(code ?? 0))
  })
}

// `connectai down` — stop the stack. Extra args (e.g. `-v` to wipe volumes) pass
// through. Volumes are preserved by default so the brain survives a restart.
export async function down(dir, extra = []) {
  return runCompose(dir, ['down', ...extra])
}

// `connectai logs` — tail logs. Defaults to follow; extra args pass through
// (e.g. `connectai logs api`).
export async function logs(dir, extra = []) {
  const args = extra.length ? ['logs', ...extra] : ['logs', '-f']
  return runCompose(dir, args)
}

export function extractSetupTokenLines(logOutput) {
  return String(logOutput ?? '')
    .split('\n')
    .filter((l) => /setup token/i.test(l))
}

export function extractLatestSetupToken(logOutput) {
  const tokens = extractSetupTokenLines(logOutput)
    .map((line) => line.match(/setup token:\s*([A-Za-z0-9_-]+)/i)?.[1] ?? null)
    .filter(Boolean)
  return tokens.at(-1) ?? null
}

export function parseBootstrapStatus(body) {
  try {
    const parsed = JSON.parse(String(body ?? ''))
    if (typeof parsed?.configured === 'boolean') {
      return { known: true, configured: parsed.configured }
    }
    if (typeof parsed?.data?.configured === 'boolean') {
      return { known: true, configured: parsed.data.configured }
    }
  } catch {}
  return { known: false, configured: false }
}

export async function getBootstrapStatus(url = BOOTSTRAP_STATUS_URL) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 2000)
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) return { reachable: true, known: false, configured: false }
    return { reachable: true, ...parseBootstrapStatus(await res.text()) }
  } catch {
    return { reachable: false, known: false, configured: false }
  } finally {
    clearTimeout(timeout)
  }
}

// `connectai token` — print the one-time setup token the api logs at boot. The
// token is emitted to the api logs only (never over the network), so we grep them.
export function printSetupToken(dir) {
  const res = spawnSync('docker', [...composeArgs(dir), 'logs', '--no-color', 'api'], {
    env: composeEnv(dir),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.status !== 0 || !res.stdout) {
    return { found: false, token: null, lines: [] }
  }
  const lines = extractSetupTokenLines(res.stdout)
  const token = extractLatestSetupToken(res.stdout)
  return { found: Boolean(token), token, lines }
}
