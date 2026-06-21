// Shared constants for the @connectai/selfhost CLI.
import os from 'node:os'
import path from 'node:path'

// The pinned GHCR image tag for the packaged installer's first-party services.
// The bundle uses one merged backend image (connectai-app) for both api + worker,
// plus the console image. The CLI exports this as CONNECTAI_IMAGE_TAG so the
// bundled image-based compose resolves ghcr.io/connectai-os/connectai-*:<tag>.
//
// CON-258: the packaged installer must default to a PULLABLE release tag. `latest`
// was not guaranteed to exist in GHCR, which broke `npx @connectai/selfhost run`
// before first boot. Keep this pinned to a verified published tag; operators may
// still override it with --tag / CONNECTAI_IMAGE_TAG.
export const DEFAULT_IMAGE_TAG = 'v0.1.14'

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
