#!/usr/bin/env bash
# Build (and optionally publish) the versioned self-host images: api, loop-svc,
# and the operator console. This is the producer side of the prebuilt-image path
# (TASK-19): an operator who does not want a cold source build on their machine
# pulls these instead of building from `build:` in docker-compose.selfhost.yml.
#
# Usage:
#   scripts/selfhost/build-images.sh                 # build all three, local tags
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
#             it is baked into the api + loop-svc images as COBRAIN_LICENSE_TRUST_BUNDLE,
#             which ARMS license enforcement. Leave UNSET to build the dormant OSS / eval
#             image. Public keys only; the signing private key never touches this build.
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
  # PUBLIC-key trust bundle into the api + loop-svc (the two enforcement points),
  # which arms license enforcement. Set LICENSE_TRUST_BUNDLE to the `{ kid: pubkey }`
  # JSON exported from the offline issuer ceremony (scripts/issuer/CEREMONY.md). LEAVE
  # IT UNSET to build the OSS / eval image, where the layer stays dormant. Public keys
  # only: the signing private key never leaves offline custody, never touches CI.
  if [[ ( "${image}" == "connectai-api" || "${image}" == "connectai-loop-svc" ) && -n "${LICENSE_TRUST_BUNDLE:-}" ]]; then
    args+=(--build-arg "COBRAIN_LICENSE_TRUST_BUNDLE=${LICENSE_TRUST_BUNDLE}")
  fi
  docker build -f "${ROOT}/${dockerfile}" -t "${ref}" "${args[@]}" "${ROOT}"
  if [[ "${PUSH}" == "1" ]]; then
    echo "==> pushing ${ref}"
    docker push "${ref}"
  fi
}

build_one "connectai-api" "Dockerfile"
build_one "connectai-loop-svc" "Dockerfile.loop-svc"
build_one "connectai-console" "Dockerfile.console"

echo
echo "Built: ${REGISTRY}/connectai-{api,loop-svc,console}:${TAG}"
if [[ "${PUSH}" != "1" ]]; then
  echo "(not pushed; set PUSH=1 and \`docker login ${REGISTRY%%/*}\` to publish)"
fi
echo "To run these instead of building: uncomment the matching \`image:\` lines in"
echo "docker-compose.selfhost.yml (and set them to this TAG), then comment the \`build:\` blocks."
