// Shared constants for the @connectai/selfhost CLI.
import os from 'node:os'
import path from 'node:path'

// The bundled deploy assets. We bundle BackendEngineer's CANONICAL image-based
// compose (CON-130, merged as docker-compose.selfhost.images.yml) verbatim, so the
// CLI never ships a divergent fork. Re-sync this file from repo root on a CON-130
// change (see assets/README sync note).
export const COMPOSE_FILENAME = 'docker-compose.selfhost.images.yml'

// The pinned GHCR image tag for the first-party services (api, loop-svc, console).
// The CLI exports this as CONNECTAI_IMAGE_TAG so the bundled compose resolves
// ghcr.io/joi-fairshare/connectai-*:${CONNECTAI_IMAGE_TAG}. Matches the canonical
// compose default (CON-130). The GHCR release workflow publishes this tag on a
// tagged release; override with --tag / the env var to run a different one.
export const DEFAULT_IMAGE_TAG = 'v0.1.0'

// CON-94 right-sized local default chat model. The compose's model-pull init step
// reads it via OLLAMA_MODEL; the embed model (mxbai-embed-large) is fixed there.
export const DEFAULT_CHAT_MODEL = 'qwen2.5:1.5b'

// Default working directory: where the bundled assets + generated .env live.
export const DEFAULT_DIR = path.join(os.homedir(), '.connectai')

// Stable surfaces the boot brings up.
export const CONSOLE_URL = 'http://localhost:5273'
export const API_HEALTH_URL = 'http://localhost:4000/health'

// Resource advisories (warn, never block) — the CON-94 footprint.
export const MIN_RAM_GB = 8
export const MIN_DISK_GB = 10
