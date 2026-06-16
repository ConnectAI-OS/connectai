#!/usr/bin/env bash
# Build (and optionally publish) the versioned self-host images: the merged
# api+worker `app` image (CON-194) and the operator console. This is the producer
# side of the prebuilt-image path (TASK-19): an operator who does not want a cold
# source build on their machine pulls these instead of building from `build:` in
# docker-compose.selfhost.yml.
#
# CON-194: the api and loop-svc services now share ONE merged image
# (connectai-app), built from the single root Dockerfile. The runtime role
# (api | worker) is selected by app-entrypoint.sh. This replaces the old separate
# connectai-api (1.34 GB) + connectai-loop-svc (3.59 GB) images with one ~1.3 GB
# image pulled once.
#
# Usage:
#   scripts/selfhost/build-images.sh                 # build both, local tags
#   TAG=v0.1.0 scripts/selfhost/build-images.sh      # build with an explicit tag
#   PUSH=1 REGISTRY=ghcr.io/your-org \
#     TAG=v0.1.0 scripts/selfhost/build-images.sh    # build AND push to a registry
#
# Env:
#   REGISTRY  image namespace (default ghcr.io/connectai-os)
#   TAG       image tag       (default: "latest", to match the commented `image:`
#             refs in docker-compose.selfhost.yml which pin :latest; set TAG=vX.Y.Z
#             for a versioned release and pin the same tag in the compose)
#   PUSH      "1" to `docker push` after building (needs `docker login` first)
#   LICENSE_TRUST_BUNDLE
#             COMMERCIAL release only: the `{ "<kid>": "<base64url-pubkey>" }` JSON
#             from the offline issuer ceremony (scripts/issuer/CEREMONY.md). When set,
#             it is baked into the merged app image as COBRAIN_LICENSE_TRUST_BUNDLE,
#             which ARMS license enforcement (one bundle arms BOTH the api and worker
#             roles). Leave UNSET to build the dormant OSS / eval image. Public keys
#             only; the signing private key never touches this build.
#
# NOTE (honest): publishing requires registry credentials (a `docker login` to
# ghcr.io or your registry) that are a CI/release concern, not part of an operator
# checkout. This script + the commented `image:` refs in the compose are the
# mechanism; the actual publish is a release/CI step. The working DEFAULT in the
# compose stays `build:`, so a clean checkout never needs these images to exist.
#
# CI: .github/workflows/release-selfhost.yml runs this with PUSH=1 on a tagged
# release to publish to GHCR (CON-130). The no-source boot path that consumes the
# published images is docker-compose.selfhost.images.yml (it pulls, never builds).
# No em dashes (CLAUDE.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Default TAG to "latest" so the commented `image:` refs in
# docker-compose.selfhost.yml (which pin :latest) work VERBATIM after a default
# build + uncomment. Pass TAG=vX.Y.Z for a versioned release (and pin that same tag
# in the compose).
REGISTRY="${REGISTRY:-ghcr.io/connectai-os}"
TAG="${TAG:-latest}"
PUSH="${PUSH:-0}"

# service -> Dockerfile (build context is always the repo root).
build_one() {
  local image="$1" dockerfile="$2"
  local ref="${REGISTRY}/${image}:${TAG}"
  echo "==> building ${ref}  (-f ${dockerfile})"
  local args=()
  # The console bakes the API base URL at build time; pass it through if set so a
  # published console image targets the right API origin.
  if [[ "${image}" == "connectai-console" && -n "${VITE_API_BASE_URL:-}" ]]; then
    args+=(--build-arg "VITE_API_BASE_URL=${VITE_API_BASE_URL}")
  fi
  # CON-52 / CON-34 key custody: the COMMERCIAL release bakes the pinned issuer
  # PUBLIC-key trust bundle into the merged app image (which is BOTH enforcement
  # points: the api request path AND the worker brain-mutating jobs), which arms
  # license enforcement. Set LICENSE_TRUST_BUNDLE to the `{ kid: pubkey }` JSON
  # exported from the offline issuer ceremony (scripts/issuer/CEREMONY.md). LEAVE
  # IT UNSET to build the OSS / eval image, where the layer stays dormant. Public
  # keys only: the signing private key never leaves offline custody, never touches CI.
  if [[ "${image}" == "connectai-app" && -n "${LICENSE_TRUST_BUNDLE:-}" ]]; then
    args+=(--build-arg "COBRAIN_LICENSE_TRUST_BUNDLE=${LICENSE_TRUST_BUNDLE}")
  fi
  docker build -f "${ROOT}/${dockerfile}" -t "${ref}" "${args[@]}" "${ROOT}"
  if [[ "${PUSH}" == "1" ]]; then
    echo "==> pushing ${ref}"
    docker push "${ref}"
  fi
}

# CON-194: one merged image for both the api and worker roles (was: separate
# connectai-api + connectai-loop-svc), plus the console.
build_one "connectai-app" "Dockerfile"
build_one "connectai-console" "Dockerfile.console"

echo
echo "Built: ${REGISTRY}/connectai-{app,console}:${TAG}"
if [[ "${PUSH}" != "1" ]]; then
  echo "(not pushed; set PUSH=1 and \`docker login ${REGISTRY%%/*}\` to publish)"
fi
echo "To run these instead of building: set CONNECTAI_APP_IMAGE=${REGISTRY}/connectai-app:${TAG}"
echo "in deploy/selfhost/.env (and uncomment the console \`image:\` line / comment its \`build:\`),"
echo "then comment the api \`build:\` block in docker-compose.selfhost.yml."
