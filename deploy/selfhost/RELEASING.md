# Self-Host Releasing

This is the internal checklist for publishing a self-host release without drifting tags across the packaged installer, docs, and images.

## Release unit

- `connectai-app` is the backend runtime release unit for self-host.
- `apps/api` and `apps/loop-svc` both run from the same `ghcr.io/connectai-os/connectai-app:<tag>` image.
- Connector runtime changes are not released until that shared backend image is published and verified.

## Authoritative tag source

- The packaged installer default lives in `packages/selfhost-cli/lib/constants.js` as `DEFAULT_IMAGE_TAG`.
- `packages/selfhost-cli/assets/docker-compose.selfhost.yml` and `scripts/selfhost/build-images.sh` must match that tag.
- Override `TAG` or `CONNECTAI_IMAGE_TAG` only for an intentional release candidate or rollback.

## Checklist

1. Decide the release tag and update `DEFAULT_IMAGE_TAG` only after the GHCR pair for that tag is known to exist.
2. Verify the bundled compose defaults and CLI docs still point at the same tag.
3. Run `npm test -w @connectai/selfhost`.
4. Run `node --test scripts/selfhost/up.test.mjs`.
5. Publish the npm package with `.github/workflows/publish-selfhost.yml` when shipping a new installer version.
6. Publish images with `.github/workflows/publish-selfhost-images.yml` or `scripts/selfhost/build-images.sh`.
7. Verify both GHCR manifests resolve:
   - `ghcr.io/connectai-os/connectai-app:<tag>`
   - `ghcr.io/connectai-os/connectai-console:<tag>`
8. For connector runtime work, prove the worker path as part of release evidence:
   - `api -> queue -> loop-svc -> ingest`
9. Record the shipped tag in the operator notes so docs and rollout guidance stay aligned.
