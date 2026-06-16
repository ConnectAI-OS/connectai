// Node-native pre-flight. Hard-gates the two things the boot genuinely cannot run
// without (a running Docker daemon + Compose v2); everything else (RAM, disk) is an
// advisory WARNING per CON-131 scope item 2. Every failure message is actionable
// and copy-pasteable.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { MIN_RAM_GB, MIN_DISK_GB } from './constants.js'

const GB = 1024 ** 3

function tryExec(cmd, args) {
  try {
    return { ok: true, out: execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString() }
  } catch (err) {
    return { ok: false, err }
  }
}

// Returns { ok, errors: [...], warnings: [...] }. Pure-ish: takes injectable probes
// for testing (exec/totalmem/diskFreeBytes), defaulting to the real environment.
export function runPreflight(dir, probes = {}) {
  const exec = probes.exec ?? tryExec
  const totalmem = probes.totalmem ?? (() => os.totalmem())
  const diskFreeBytes = probes.diskFreeBytes ?? defaultDiskFree

  const errors = []
  const warnings = []

  // 1. docker present?
  if (!exec('docker', ['--version']).ok) {
    errors.push(
      'Docker is not installed or not on PATH.\n' +
        '      Install Docker Desktop (macOS/Windows) or Docker Engine (Linux):\n' +
        '        https://docs.docker.com/get-docker/',
    )
    // No daemon/compose checks make sense without the binary.
    return { ok: false, errors, warnings }
  }

  // 2. docker daemon running? `docker info` exits non-zero when the daemon is down.
  if (!exec('docker', ['info']).ok) {
    errors.push(
      'The Docker daemon is not running (could not reach it via `docker info`).\n' +
        '      Start Docker Desktop, or on Linux: `sudo systemctl start docker`.',
    )
  }

  // 3. Compose v2? `docker compose version` is the v2 plugin (v1 was `docker-compose`).
  const compose = exec('docker', ['compose', 'version'])
  if (!compose.ok) {
    errors.push(
      'Docker Compose v2 is not available (`docker compose version` failed).\n' +
        '      Update Docker Desktop, or install the compose plugin:\n' +
        '        https://docs.docker.com/compose/install/',
    )
  }

  // 4. RAM advisory (warn only).
  const ramGb = totalmem() / GB
  if (ramGb < MIN_RAM_GB) {
    warnings.push(
      `Detected ~${ramGb.toFixed(1)} GB RAM; the default stack (Postgres, Infisical, ` +
        `API, loop worker, console, Ollama) wants ~${MIN_RAM_GB} GB to boot comfortably. ` +
        `It may still come up, but a larger local model will OOM the embedder. ` +
        `Continuing.`,
    )
  }

  // 5. Disk advisory (warn only). The Ollama models alone are multi-GB.
  try {
    const freeGb = diskFreeBytes(dir) / GB
    if (Number.isFinite(freeGb) && freeGb < MIN_DISK_GB) {
      warnings.push(
        `Only ~${freeGb.toFixed(1)} GB free on the install volume; budget ~${MIN_DISK_GB} GB ` +
          `for the images + Ollama models. Continuing.`,
      )
    }
  } catch {
    /* statfs unavailable on this platform/Node; skip the disk advisory silently */
  }

  return { ok: errors.length === 0, errors, warnings }
}

function defaultDiskFree(dir) {
  // fs.statfsSync landed in Node 18.15. Probe the existing parent if dir is not yet
  // created so the install-target volume is what we measure.
  const target = fs.existsSync(dir) ? dir : os.homedir()
  if (typeof fs.statfsSync !== 'function') return NaN
  const s = fs.statfsSync(target)
  return s.bavail * s.bsize
}
