// Materialize the bundled deploy assets into the working dir, preserving the
// repo-relative layout the boot scripts expect:
//
//   <dir>/docker-compose.selfhost.images.yml
//   <dir>/deploy/selfhost/.env.example
//   <dir>/scripts/selfhost/{up,provision-infisical,check-origins}.sh
//
// (up.sh computes ROOT as ../.. of its own path, so this exact layout makes the
// clone-free bundle behave like a checkout.) Idempotent: static assets are
// refreshed every run so an upgraded CLI overwrites stale copies; the generated
// `.env` is NEVER touched here (env.js owns it and must not be clobbered).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const ASSETS_DIR = path.join(here, '..', 'assets')

// Static files that are safe to (re)write on every run, with their POSIX mode.
const FILES = [
  { rel: 'docker-compose.selfhost.images.yml', mode: 0o644 },
  { rel: 'deploy/selfhost/.env.example', mode: 0o644 },
  { rel: 'scripts/selfhost/up.sh', mode: 0o755 },
  { rel: 'scripts/selfhost/provision-infisical.sh', mode: 0o755 },
  { rel: 'scripts/selfhost/check-origins.sh', mode: 0o755 },
]

export function materializeAssets(dir, assetsDir = ASSETS_DIR) {
  const written = []
  for (const f of FILES) {
    const src = path.join(assetsDir, f.rel)
    const dest = path.join(dir, f.rel)
    if (!fs.existsSync(src)) {
      throw new Error(`bundled asset missing: ${src} (package files corrupted?)`)
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
    try {
      fs.chmodSync(dest, f.mode)
    } catch {
      /* best-effort on non-POSIX */
    }
    written.push(f.rel)
  }
  return written
}
