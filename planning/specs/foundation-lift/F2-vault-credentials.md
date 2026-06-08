# F2: Vault + Credential Model

> Stage F2 of the cobrain-os foundation-lift. Lifts the hardened credential vault from the
> crew-workforce (predecessor) `agent-configuration-service` wholesale (pivot verdict: LIFT WHOLESALE)
> into a standalone `@connectai/vault` package, and adds the `Credential` model + `CredentialType`
> enum to `@connectai/database`. No em dashes in prose (CLAUDE.md).

## Objective

Stand up ConnectAI's credential vault: a single API (`saveCredential` / `getCredential` /
`deleteCredential` / `listCredentials`) that stores credential **metadata** as a workspace-scoped
DB row and the **plaintext** payload (OAuth tokens, sessions, API keys) only in the secrets vault
under the `cred_<id>` key convention. Plaintext never touches the database (database privacy rule
§5: "No secrets in the database"). Production resolves secrets through Infisical; dev resolves them
through a local AES-256-GCM file fallback so the stack boots without an Infisical identity.

This package is the secrets substrate every downstream connector (F-series Gmail/Google OAuth,
browser `storageState` sessions) depends on. It is the first of the two crown-jewel surfaces named
in the database privacy rule (the vault and the derived zone).

## Depends on

- **F1 (`@connectai/database` exists)** - already present in this worktree. `packages/database` is
  Prisma 6 + pgvector, exports the generated client and a `prisma` singleton from
  `packages/database/src/index.ts` (`export * from './generated/prisma/index.js'`). The
  `Workspace` model exists (`schema.prisma:135`) and is the tenant key for the new `Credential`
  relation.
- **dev:stack** (`scripts/dev/start-local-stack.sh`) - already runs Postgres (pgvector/pgvector:pg16
  on :5432) + Infisical (cobrain-infisical on :8082) + Redis. Infisical provisioning is idempotent
  and the api boots on the `ENCRYPTION_SECRET` dev fallback whether or not an Infisical identity is
  provisioned, so F2's dev path works with the AES fallback alone.
- **Env contract** already stubbed in `.env.local.example`: `DATABASE_URL`, `INFISICAL_SITE_URL`
  (=`http://localhost:8082`), `INFISICAL_CLIENT_ID/SECRET/PROJECT_ID`, `INFISICAL_ENVIRONMENT`
  (=`dev`), `ENCRYPTION_SECRET` (64 hex chars).

## Source files to lift

All sources are READ-ONLY reference (`crew-workforce` predecessor codebase). NEVER modify them.

| source | what | verdict |
|--------|------|---------|
| `crew-workforce/agent-configuration-service/src/lib/vault/vault.ts` | The public vault API: `saveCredential` (upsert metadata row, then write plaintext to `cred_<id>`, with create-only compensation on write failure), `getCredential`, `deleteCredential` (DB row first, then vault), `listCredentials`. `CredentialNotFoundError`, `CredentialPayloadSchema` (zod `z.record`). | **LIFT** verbatim except imports (re-point `@/db/client` → `@connectai/database`, `@/generated/prisma/enums` → `@connectai/database`). |
| `crew-workforce/agent-configuration-service/src/lib/vault/infisical-client.ts` | The secrets backend: `writeSecret` / `readSecret` / `deleteSecret`. Production path = Infisical SDK (lazy-imported `@infisical/sdk`, universal-auth, create-then-update-on-409 via `isConflictError`). Dev path = inline AES-256-GCM (`localEncrypt`/`localDecrypt`, key from `ENCRYPTION_SECRET`, blob = `base64(IV[12] | tag[16] | ciphertext)`) persisted to a JSON file (`LOCAL_SECRET_STORE_PATH`, default `/tmp/...`, mode 0o600, 1000-entry cap). Hard-fails if `NODE_ENV=production` and Infisical unconfigured. | **LIFT** verbatim except: (1) re-default `LOCAL_STORE_PATH` to a connectai name; (2) delete the stale top-of-file TODO referencing predecessor config/provisioning duplication. No `@/` imports in this file. |
| `crew-workforce/agent-configuration-service/src/lib/vault/index.ts` | Barrel: re-exports the vault API + `writeSecret/readSecret/deleteSecret`. | **LIFT** verbatim. |
| `crew-workforce/agent-configuration-service/src/lib/vault/encrypt.ts` | Standalone AES-256-GCM (`encryptCredential`/`decryptCredential` + `encryptString`/`decryptString` aliases), `iv:tag:enc` **hex-joined** format. | **DROP.** Confirmed UNUSED: neither `vault.ts` nor `infisical-client.ts` imports it. `infisical-client.ts` carries its own inline `localEncrypt`/`localDecrypt` with a *different* wire format (base64-concatenated, not hex-joined). The "Aliases used by vault.ts" comment is stale - vault.ts imports `writeSecret/readSecret/deleteSecret` from `./infisical-client`, not from `./encrypt`. Lifting it would ship dead code and a second, divergent crypto path. |
| `crew-workforce/agent-configuration-service/src/lib/vault/__tests__/vault.test.ts` | Vault round-trip test. | **LIFT + adapt** (re-point imports; see Adaptation). |
| `crew-workforce/agent-configuration-service/src/__tests__/lib/vault/encrypt.test.ts` | Tests for `encrypt.ts`. | **DROP** with `encrypt.ts` (the symbol under test is being removed). |
| `crew-workforce/packages/database/prisma/schema.prisma` lines 220-248 (`enum CredentialType`), 2747-2770 (`model Credential`) | The credential metadata model + provider-type enum. | **LIFT the model + enum, TRIM the enum** to providers connectai ships and strip predecessor-only back-relations (see below). |

## Target files in connectai

Package `@connectai/vault` lives at `packages/vault/`. Worktree root:
`/home/thor/repos/cobrain-os/.worktrees/foundation-lift`.

| target | from source | notes |
|--------|-------------|-------|
| `packages/vault/package.json` | (new) | `name: "@connectai/vault"`, `private`, `type: module`, `main`/`types`/`exports` → `src/index.ts` (mirror `@connectai/database`'s shape). `dependencies`: `@connectai/database: "*"`, `zod`, `@infisical/sdk`. `devDependencies`: `vitest`, `@types/node`, `typescript`. Scripts: `test: "vitest run"`, `typecheck: "tsc --noEmit"`. |
| `packages/vault/tsconfig.json` | (new) | `extends: "../../tsconfig.base.json"`, `types: ["node"]`, `include: ["src/**/*.ts"]` (mirror `packages/database/tsconfig.json`). |
| `packages/vault/vitest.config.ts` | (new) | Minimal vitest config (node environment). |
| `packages/vault/src/vault.ts` | `vault/vault.ts` | Re-point imports only (see Adaptation). Body verbatim. |
| `packages/vault/src/infisical-client.ts` | `vault/infisical-client.ts` | Drop stale TODO header; re-default local store path. Body otherwise verbatim. |
| `packages/vault/src/index.ts` | `vault/index.ts` | Verbatim barrel. |
| `packages/vault/src/__tests__/vault.test.ts` | `vault/__tests__/vault.test.ts` | Re-point imports; set `ENCRYPTION_SECRET` + clear Infisical env so the dev AES fallback drives the test. |
| `packages/vault/src/__tests__/infisical-client.test.ts` | (new, recommended) | Direct round-trip + tamper test over the dev fallback (replaces the dropped `encrypt.test.ts` coverage so the AES path stays tested). |
| `packages/database/prisma/schema.prisma` | source `enum CredentialType` + `model Credential` | Add the trimmed enum + model (see Adaptation). Add the `credentials Credential[]` back-relation to `model Workspace`. |
| `packages/database/prisma/migrations/<ts>_add_credential/migration.sql` | (generated) | Produced by `prisma migrate dev --name add_credential`. |
| `.env.local.example` | (already present) | No change needed - vault env keys are already stubbed. Confirm only. |

## Implementation steps

1. **Schema (database package).** In `packages/database/prisma/schema.prisma`:
   - Add the trimmed `enum CredentialType` (see Adaptation for the exact member list).
   - Add `model Credential` scoped to `Workspace`, `@@unique([workspaceId, label])`,
     `@@index([workspaceId, type, createdAt])`. Strip every predecessor-only back-relation
     (`stepCredentials`, `workerCredentials`, `workerChannels`, `contentIntegrations`,
     `contentAccounts`, `providerConnection`, `providerAccounts`, `workersUsingForEmail`,
     `outreachMessageAttempts`, `emailSendAudits`) - none of those models exist in connectai. The
     connectai row is metadata-only: `id`, `workspaceId`, `workspace` relation, `type`, `label`,
     `createdAt`. No `encryptedValue` column (privacy rule §5).
   - Add `credentials Credential[]` to `model Workspace` (around line 135-157).
2. **Migrate + generate.** With `DATABASE_URL` pointed at a pgvector Postgres:
   `npm run db:migrate:dev -w @connectai/database -- --name add_credential` then
   `npm run db:generate -w @connectai/database`. Confirm `CredentialType` + `Credential` appear in
   `packages/database/src/generated/prisma`.
3. **Scaffold `packages/vault/`.** Create `package.json`, `tsconfig.json`, `vitest.config.ts`,
   `src/`, `src/__tests__/`.
4. **Copy + re-point `src/vault.ts`.** Imports become:
   `import { prisma } from '@connectai/database'` and
   `import type { CredentialType } from '@connectai/database'`. Everything else verbatim.
5. **Copy `src/infisical-client.ts`.** Delete the 4-line predecessor TODO header. Re-default the local
   store path constant to a connectai-namespaced file (e.g.
   `process.env.LOCAL_SECRET_STORE_PATH ?? '/tmp/cobrain-local-secrets.json'`). Body otherwise
   verbatim, including the `NODE_ENV==='production'` hard-fail guards in all three functions.
6. **Copy `src/index.ts`** verbatim.
7. **Port tests.** Adapt `vault.test.ts` imports; add `infisical-client.test.ts` covering AES
   round-trip + tamper rejection over the dev fallback (replacing the dropped `encrypt.test.ts`).
8. **Wire the workspace.** `@connectai/vault` is picked up by the npm `workspaces: ["packages/*"]`
   glob automatically. Run `npm install` at the worktree root to link it.
9. **Validate.** Typecheck both packages; run vault tests; run the migration clean against a
   throwaway pgvector DB (see Implementer subagent brief).

## Adaptation / coupling to sever

- **Re-point Prisma imports.** predecessor `@/db/client` → `@connectai/database` (singleton `prisma`).
  predecessor `@/generated/prisma/enums` → `@connectai/database` (enums are re-exported from the package
  root via `export * from './generated/prisma/index.js'`; there is no `@/generated/prisma` alias in
  connectai). Use `import type { CredentialType }` (it is a type-only use).
- **Drop `encrypt.ts` + its test.** Dead code with a divergent crypto wire format. Do not lift.
- **Trim `CredentialType`.** predecessor ships 24 members. ConnectAI ships only the providers it actually
  has connectors for. **Minimum required:** `GOOGLE`, `GMAIL_OAUTH`, `API_KEY`,
  `USERNAME_PASSWORD`. Recommended also-keep for near-term connectors / browser sessions:
  `SESSION_TOKEN`, `CUSTOM`. **Full predecessor list (for reference, do NOT ship wholesale):** `GOOGLE,
  GITHUB, SLACK, NOTION, AIRTABLE, HUBSPOT, SALESFORCE, ANTHROPIC_API_KEY, OPENAI_API_KEY,
  NVIDIA_API_KEY, GEMINI_API_KEY, API_KEY, USERNAME_PASSWORD, SSH_KEY, SESSION_TOKEN, CUSTOM,
  DISCORD, TEAMS, WEBHOOK, EMAIL, TELEGRAM, GMAIL_OAUTH, OUTLOOK_OAUTH`. Keep the `GMAIL_OAUTH`
  doc-comment (it documents the Infisical payload shape `{ provider, refreshToken, emailAddress,
  scopes }`). Adding members later is a non-breaking enum extension, so trim aggressively now.
- **Strip predecessor-only relations from `model Credential`** (listed in Implementation step 1). The
  connectai row is metadata-only.
- **Local store path.** Re-default to `/tmp/cobrain-local-secrets.json` so dev secret files don't
  collide with a predecessor checkout on the same machine.
- **Production hard-fail (keep as-is).** All three `infisical-client` functions already throw when
  `NODE_ENV==='production'` and Infisical is unconfigured. Preserve verbatim - this is the guard
  that prevents prod silently falling back to a `/tmp` plaintext-equivalent.
- **AES dev fallback env.** `ENCRYPTION_SECRET` must be 64 hex chars (32 bytes); `getLocalKey`
  throws otherwise. Already stubbed in `.env.local.example`.
- **Infisical env.** `INFISICAL_CLIENT_ID/SECRET/PROJECT_ID/SITE_URL/ENVIRONMENT`. `isInfisicalConfigured`
  keys off ID+SECRET+PROJECT_ID; when all present the SDK path activates, else the AES fallback.

## Acceptance criteria

- **Dev round-trip (AES fallback).** With `ENCRYPTION_SECRET` set (64 hex) and Infisical env unset,
  `saveCredential(ws, label, 'API_KEY', { key: 'x' })` then `getCredential(ws, label)` returns the
  exact payload. A `Credential` metadata row exists (`id`, `workspaceId`, `label`, `type`,
  `createdAt`; **no plaintext column**), and the plaintext is stored under `cred_<id>` in the local
  store file (mode 0600, blob = `base64(IV|tag|ciphertext)`).
- **Infisical round-trip.** With `dev:stack` Infisical provisioned and
  `INFISICAL_CLIENT_ID/SECRET/PROJECT_ID/SITE_URL/ENVIRONMENT` set, the same round-trip resolves
  through the Infisical SDK (secret `cred_<id>` present in the `dev` environment of the project),
  not the local file.
- **Compensation.** A forced `writeSecret` failure on a *new* credential rolls back the just-created
  DB row; a failure on an *update* leaves the prior row intact.
- **Delete ordering.** `deleteCredential` removes the DB row, then the vault secret.
- **Migration clean.** `prisma migrate dev` against a fresh pgvector DB applies with no drift; a
  second `prisma migrate status` reports up-to-date. `prisma generate` emits `CredentialType` +
  `Credential` into the client.
- **Tamper rejection.** A mutated local blob fails GCM auth on `getCredential`.
- **Ported tests green.** `vault.test.ts` (adapted) + the new `infisical-client.test.ts` pass under
  vitest; `@connectai/vault` and `@connectai/database` both typecheck.
- **No plaintext leakage.** No credential payload appears in any DB column or log line.

## Review focus

- **Security / secrets handling (primary).** Confirm zero plaintext in the DB (no `encryptedValue`
  column survived the lift); `cred_<id>` keying is intact; the `NODE_ENV==='production'` hard-fail
  guards are present in all three `infisical-client` functions; local store file is mode 0600; the
  AES path uses a fresh random 12-byte IV per write and validates the GCM auth tag on read; the
  64-hex key length check is enforced. Verify the dropped `encrypt.ts` left no dangling import.
- **Correctness.** Create-vs-update compensation logic in `saveCredential` (delete-on-write-failure
  only for the create case); delete ordering (DB row first); `isConflictError` create-then-update
  fallback only fires on 409/duplicate, re-throws on auth/network errors; `CredentialPayloadSchema`
  parse on read.
- **TS.** `import type` for `CredentialType`; ESM `.js`-extension import discipline matches
  `@connectai/database`'s `moduleResolution: bundler` setup; no `@/` aliases leaked from predecessor; strict
  mode clean.

## Risks / open questions

- **Infisical SDK surface drift.** The lifted `InfisicalSdkClient` type and `@infisical/sdk`
  universal-auth shape were pinned against the predecessor version. Confirm the version connectai installs
  exposes `createSecret/updateSecret/getSecret/deleteSecret` with the same option names; if the SDK
  moved, the inline structural type at the top of `infisical-client.ts` will need a matching bump.
- **dev:stack Infisical project bootstrap.** The Infisical round-trip acceptance criterion requires a
  provisioned machine identity + project. `start-local-stack.sh` provisions this idempotently and
  back-fills `.env.local`, but a clean machine may need one `dev:stack` run first. The AES fallback
  path needs none of this and is the default test path.
- **Enum trim reversibility.** Trimming `CredentialType` is safe to extend later (additive enum
  change), but make sure no other foundation-lift stage assumes a predecessor-only member (e.g.
  `OUTLOOK_OAUTH`, `SLACK`) before the connector exists.
- **Local store concurrency.** The local file store is last-write-wins with no locking (dev-only,
  acceptable). Note it; do not harden.
- **`zod` version.** `CredentialPayloadSchema` uses `z.record(z.string(), z.unknown())`. Confirm the
  installed zod version accepts that two-arg `z.record` signature; older zod takes a single value
  schema. Pin accordingly.

## Implementer subagent brief

> Paste-ready. The implementer must NOT run git and must NOT modify the `crew-workforce` reference
> repo (read-only). Work only inside the worktree below.

**Worktree (cwd):** `/home/thor/repos/cobrain-os/.worktrees/foundation-lift`

**Read-only sources (NEVER modify):**
- `/home/thor/repos/crew-workforce/agent-configuration-service/src/lib/vault/vault.ts`
- `/home/thor/repos/crew-workforce/agent-configuration-service/src/lib/vault/infisical-client.ts`
- `/home/thor/repos/crew-workforce/agent-configuration-service/src/lib/vault/index.ts`
- `/home/thor/repos/crew-workforce/agent-configuration-service/src/lib/vault/__tests__/vault.test.ts`
- `/home/thor/repos/crew-workforce/packages/database/prisma/schema.prisma`
  (`enum CredentialType` ~L220-248, `model Credential` ~L2747-2770)
- DO NOT lift `…/vault/encrypt.ts` or `…/__tests__/lib/vault/encrypt.test.ts` (dropped).

**Targets to create / edit:**
- CREATE `packages/vault/{package.json,tsconfig.json,vitest.config.ts}`
- CREATE `packages/vault/src/{vault.ts,infisical-client.ts,index.ts}`
- CREATE `packages/vault/src/__tests__/{vault.test.ts,infisical-client.test.ts}`
- EDIT `packages/database/prisma/schema.prisma` (add trimmed `enum CredentialType` + metadata-only
  `model Credential` + `credentials Credential[]` on `model Workspace`)
- GENERATE `packages/database/prisma/migrations/<ts>_add_credential/migration.sql`

**Re-point imports in `vault.ts`:** `@/db/client` → `@connectai/database` (named `prisma`);
`@/generated/prisma/enums` → `@connectai/database` (`import type { CredentialType }`).
**In `infisical-client.ts`:** delete the 4-line predecessor TODO header; re-default local store path to
`/tmp/cobrain-local-secrets.json`. Keep all `NODE_ENV==='production'` hard-fails verbatim.
**Enum members to ship (minimum):** `GOOGLE, GMAIL_OAUTH, API_KEY, USERNAME_PASSWORD`
(recommend also `SESSION_TOKEN, CUSTOM`). Keep the `GMAIL_OAUTH` payload-shape doc-comment.

**Validate commands (run from worktree root; NO git):**
```bash
# 1. throwaway pgvector Postgres just for the migration (separate port/name; auto-removed)
docker run -d --rm --name cobrain-f2-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=connectai_f2 -p 55432:5432 pgvector/pgvector:pg16
until docker exec cobrain-f2-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55432/connectai_f2'

# 2. migrate clean + generate
npm run db:migrate:dev -w @connectai/database -- --name add_credential
npm run db:generate   -w @connectai/database
npm run db:migrate -w @connectai/database  # deploy is idempotent / no drift on a fresh DB

# 3. link the new workspace package + typecheck + test
npm install
npm run typecheck -w @connectai/database
npm run typecheck -w @connectai/vault
export ENCRYPTION_SECRET=0000000000000000000000000000000000000000000000000000000000000001
unset INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET INFISICAL_PROJECT_ID  # force AES dev fallback
npm run test -w @connectai/vault

# 4. teardown throwaway DB
docker rm -f cobrain-f2-pg
```
**Done when:** both packages typecheck, vault tests pass on the AES fallback, the migration applies
clean on the throwaway pgvector DB and `prisma generate` emits `Credential` + `CredentialType`, and
no plaintext credential column exists anywhere in the schema. Report results; do NOT commit or run
any git command.
