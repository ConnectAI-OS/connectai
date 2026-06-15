// Helpers for invoking `docker compose` against the materialized stack, and the
// thin pass-through sub-commands (down, logs, token). Centralizes the mandatory
// `--env-file <dir>/deploy/selfhost/.env -f <dir>/docker-compose.selfhost.yml`
// argv so an operator never types raw compose.
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { DEFAULT_IMAGE_TAG } from './constants.js'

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

// The env passed to every compose call: the parent env plus the pinned image tag
// (so the bundled compose resolves ghcr.io/...:${CONNECTAI_IMAGE_TAG}). Respects an
// operator-set CONNECTAI_IMAGE_TAG override.
export function composeEnv() {
  return {
    ...process.env,
    CONNECTAI_IMAGE_TAG: process.env.CONNECTAI_IMAGE_TAG || DEFAULT_IMAGE_TAG,
  }
}

// Run docker compose with inherited stdio (the operator sees live output). Resolves
// to the exit code; never throws on a non-zero exit (callers decide).
export function runCompose(dir, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn('docker', [...composeArgs(dir), ...args], {
      stdio: 'inherit',
      env: composeEnv(),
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

// `connectai token` — print the one-time setup token the api logs at boot. The
// token is emitted to the api logs only (never over the network), so we grep them.
export function printSetupToken(dir) {
  const res = spawnSync('docker', [...composeArgs(dir), 'logs', '--no-color', 'api'], {
    env: composeEnv(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.status !== 0 || !res.stdout) {
    return { found: false, lines: [] }
  }
  const lines = res.stdout
    .split('\n')
    .filter((l) => /setup token/i.test(l))
  return { found: lines.length > 0, lines }
}
