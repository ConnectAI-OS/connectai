# CON-279 — corrected self-host package release candidate `0.1.7`

Date: 2026-06-16
Status: release candidate prepared

## Problem confirmed

- The live npm release `@connectai/selfhost@0.1.6` still ships the broken model-pull path in `lib/models.js`:
  - published tarball calls `composeEnv()` with no `dir`
  - this reproduces QA's post-boot crash: `The "paths[0]" argument must be of type string. Received undefined`
- The workspace source already contains the fix:
  - `pullOne(dir, model, { spawnImpl = spawn, composeEnvImpl = composeEnv } = {})`
  - `env: composeEnvImpl(dir)`

## Release-prep change

- Bumped `packages/selfhost-cli/package.json` from `0.1.6` to `0.1.7`
- Synced the workspace lockfile package entry to `0.1.7`

## Verification

### Existing bad release

- `npm view @connectai/selfhost version dist-tags --json`
  - returned `{"version":"0.1.6","dist-tags":{"latest":"0.1.6"}}`
- `npm pack @connectai/selfhost@0.1.6`
  - downloaded the published tarball
- `tar -xOf /tmp/con279-pkg/package/lib/models.js`
  - confirmed the shipped code still uses `env: composeEnv()`

### Corrected candidate

- `npm test -w @connectai/selfhost`
  - pass, `38/38`
- `npm pack --workspace @connectai/selfhost`
  - produced `connectai-selfhost-0.1.7.tgz`
- `tar -xOf connectai-selfhost-0.1.7.tgz package/lib/models.js`
  - confirmed the packaged code now uses `env: composeEnvImpl(dir)`
- `shasum connectai-selfhost-0.1.7.tgz`
  - `b6a3361dc8001791ae2e1362e8894aa1c66b2c40  connectai-selfhost-0.1.7.tgz`

## Next release action

- Publish `@connectai/selfhost@0.1.7` via `.github/workflows/publish-selfhost.yml`
- After publish, QA should rerun the exact packaged install flow against npm `0.1.7`

## Environment gaps during this heartbeat

- Paperclip API host was not resolvable from this runner, so I could not post the issue-thread update directly.
- ConnectAI MCP tools were not exposed in this session, so CON-33 dogfooding could not be completed here.
