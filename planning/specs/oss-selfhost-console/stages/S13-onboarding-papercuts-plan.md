# S13 Implementation Plan: Onboarding papercuts

> specToProvenPR stage. One PR into `plan/oss-selfhost-console`. P1 fast-follow.

**Goal:** remove the first-time-operator friction the CTO audit flagged (F3-F6): guessing non-uniform OAuth env var names, conflating the two run paths, hunting the setup token in logs, and an optimistic RAM/inference expectation.

## Changes (docs + DX, no app/backend change)
- **`deploy/selfhost/.env.example`** (F3): a complete, commented per-connector OAuth block listing ALL 15 OAuth connectors by their EXACT var names (Google `_OAUTH_` infix, QuickBooks `INTUIT_` prefix, the rest `<PROVIDER>_CLIENT_ID`) + each redirect slug. Operator uncomments what they connect.
- **`apps/api/test/selfhost/env-example-oauth-coverage.unit.test.ts`** (the regression lock): pins `.env.example` against the `OAUTH_CONFIG` registry, so a connector added to the registry but not documented fails the test.
- **`README.md`** (F4): a one-line steer disambiguating `make selfhost` (run/evaluate, local auth) from `npm run dev:stack` (contribute, Firebase emulator).
- **`Makefile`** (F5): a `selfhost-token` target that prints the one-time setup token; referenced from `SELF_HOSTING.md`.
- **`SELF_HOSTING.md`** (F6): realistic RAM/disk + a "for real agent workloads use a GPU host or BYO inference" steer; the setup-token steps now point at `make selfhost-token`.

## Verification plan (before code)
- **Hermetic:** the coverage test proves every `OAUTH_CONFIG` connector's `clientIdEnv`/`clientSecretEnv` + slug appears in `.env.example`.
- **Live:** `make selfhost-token`'s grep extracts the token from the real api boot log line; the README/doc renders correctly.

**Gates:** `/review` to zero; tests + typecheck + lint green. `/cso` N/A (docs + DX, no auth surface).
