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
// ghcr.io/connectai-os/connectai-*:${CONNECTAI_IMAGE_TAG}. Matches the canonical
// compose default (CON-130). The GHCR release workflow publishes this tag on a
// tagged release; override with --tag / the env var to run a different one.
export const DEFAULT_IMAGE_TAG = 'v0.1.1'

// Default chat model surface for an operator-supplied Ollama endpoint. The installer
// no longer pulls models itself (CON-195), but we still accept --model / OLLAMA_MODEL
// so the operator can set the slug their remote Ollama serves.
export const DEFAULT_CHAT_MODEL = 'qwen2.5:1.5b'

// Default external Ollama URL. The installer ships NO bundled Ollama; when the
// operator chooses the ollama provider this is the default target, and they can
// still override OLLAMA_BASE_URL in deploy/selfhost/.env.
export const DEFAULT_OLLAMA_URL = 'http://host.docker.internal:11434'

// Default working directory: where the bundled assets + generated .env live.
export const DEFAULT_DIR = path.join(os.homedir(), '.connectai')

// Stable surfaces the boot brings up.
export const CONSOLE_URL = 'http://localhost:5273'
export const API_HEALTH_URL = 'http://localhost:4000/health'
export const BOOTSTRAP_STATUS_URL = 'http://localhost:4000/bootstrap/status'

// Resource advisories (warn, never block) — the CON-94 footprint.
export const MIN_RAM_GB = 8
export const MIN_DISK_GB = 10
