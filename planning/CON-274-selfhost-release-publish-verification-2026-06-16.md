# CON-274 — self-host package + image release verification (2026-06-16)

Status: RELEASE VERIFIED

Scope: verify that the released self-host installer package and its pinned image bundle are actually published, and sync the repo metadata to the shipped npm release.

## Release facts

- npm package: `@connectai/selfhost@0.1.6`
- npm dist-tag: `latest -> 0.1.6`
- git release tag: `selfhost-npm-v0.1.6`
- pinned first-party image tag consumed by the package: `v0.1.1`
- first-party images:
  - `ghcr.io/connectai-os/connectai-app:v0.1.1`
  - `ghcr.io/connectai-os/connectai-console:v0.1.1`

## Repo sync performed

- Updated `packages/selfhost-cli/package.json` version from `0.1.5` to `0.1.6`.
- Verified the working tree copies of the shipped package files match the published `selfhost-npm-v0.1.6` contents; the only repo/source drift found on this heartbeat was the stale package version field.

## Verification

### npm release

- `npm view @connectai/selfhost version dist-tags --json`
  - returned `{"version":"0.1.6","dist-tags":{"latest":"0.1.6"}}`
- `npm pack @connectai/selfhost@0.1.6`
  - downloaded `connectai-selfhost-0.1.6.tgz`
- `tar -xOf connectai-selfhost-0.1.6.tgz package/package.json`
  - confirms published package version `0.1.6`
- `tar -xOf connectai-selfhost-0.1.6.tgz package/lib/constants.js`
  - confirms `DEFAULT_IMAGE_TAG = 'v0.1.1'`

### Image bundle availability

- `docker manifest inspect ghcr.io/connectai-os/connectai-app:v0.1.1`
  - pass
- `docker manifest inspect ghcr.io/connectai-os/connectai-console:v0.1.1`
  - pass

### Release tag provenance

- `git show --stat --oneline selfhost-npm-v0.1.6`
  - resolves to commit `655aad0` with the self-host README/CLI/package refresh that matches the published npm artifact

## Notes

- ConnectAI MCP tools were not exposed in this run, so CON-33 dogfooding could not be completed from the agent workspace.
- Paperclip control-plane API was not reachable from this run (`curl: Could not resolve host: thor.tailnet.ts.net`), so issue-thread updates must be retried from a run with Paperclip network access.
