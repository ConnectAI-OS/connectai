// Helpers for invoking `docker compose` against the materialized stack, and the
// thin pass-through sub-commands (down, logs, token). Centralizes the mandatory
// `--env-file <dir>/deploy/selfhost/.env -f <dir>/docker-compose.selfhost.images.yml`
// argv so an operator never types raw compose.
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { BOOTSTRAP_STATUS_URL, DEFAULT_IMAGE_TAG, COMPOSE_FILENAME } from './constants.js'

export function composeFile(dir) {
  return path.join(dir, COMPOSE_FILENAME)
}
export function envFile(dir) {
  return path.join(dir, 'deploy', 'selfhost', '.env')
}

// The base `docker compose ...` argv (without the trailing sub-command).
export function composeArgs(dir) {
  return ['compose', '--env-file', envFile(dir), '-f', composeFile(dir)]
}

// The env passed to every compose call. Sets the two seams the canonical CON-130
// compose reads: CONNECTAI_IMAGE_TAG (pins ghcr.io/...:${tag}) and CONNECTAI_ENV_FILE
// (the absolute .env path, so env_file: resolves regardless of cwd). Both respect an
// operator-set override.
export function composeEnv(dir) {
  return {
    ...process.env,
    CONNECTAI_IMAGE_TAG: process.env.CONNECTAI_IMAGE_TAG || DEFAULT_IMAGE_TAG,
    CONNECTAI_ENV_FILE: process.env.CONNECTAI_ENV_FILE || (dir ? envFile(dir) : undefined),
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
    return { found: false, lines: [] }
  }
  const lines = extractSetupTokenLines(res.stdout)
  return { found: lines.length > 0, lines }
}
