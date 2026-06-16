// Shared constants for the @connectai/selfhost CLI.
import os from 'node:os'
import path from 'node:path'

// The pinned GHCR image tag for the first-party services (api, loop-svc, console).
// The CLI exports this as CONNECTAI_IMAGE_TAG so the bundled image-based compose
// resolves ghcr.io/connectai-os/connectai-*:${CONNECTAI_IMAGE_TAG}.
//
// COORDINATION (CON-130): BackendEngineer owns the GHCR release pipeline and the
// canonical pinned tag. Until a stable tag is published, this defaults to `latest`.
// When CON-130 publishes a pinned tag (e.g. `0.1.0` or a git-sha), change ONLY this
// constant; the compose and boot path do not change. Override at runtime with the
// CONNECTAI_IMAGE_TAG env var.
export const DEFAULT_IMAGE_TAG = 'latest'

// CON-94 right-sized local defaults: a small chat model + the 1024-dim embedder.
export const DEFAULT_CHAT_MODEL = 'qwen2.5:1.5b'
export const EMBED_MODEL = 'mxbai-embed-large'

// Default working directory for NEW packaged installs. Keep the npx installer out
// of the long-lived ~/.connectai namespace used by existing source-based/self-host
// state on dev machines; packaged installs get their own isolated boundary.
export const DEFAULT_DIR = path.join(os.homedir(), '.connectai-selfhost')
// Legacy packaged installs (0.1.4 and earlier) used ~/.connectai. Reuse that path
// only when it already looks like a packaged install we own.
export const LEGACY_DEFAULT_DIR = path.join(os.homedir(), '.connectai')

// Stable surfaces the boot brings up.
export const CONSOLE_URL = 'http://localhost:5273'
export const SETUP_URL = `${CONSOLE_URL}/setup`
export const API_HEALTH_URL = 'http://localhost:4000/health'
export const BOOTSTRAP_STATUS_URL = 'http://localhost:4000/bootstrap/status'

// Resource advisories (warn, never block) — the CON-94 footprint.
export const MIN_RAM_GB = 8
export const MIN_DISK_GB = 10
