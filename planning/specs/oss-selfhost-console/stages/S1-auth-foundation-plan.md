# S1 — Auth Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Introduce a pluggable `IdentityProvider` seam in `apps/api` so a self-host instance authenticates with first-party local credentials (no Firebase project), while the cloud Firebase path stays behavior-identical, plus a runtime-config endpoint so the SPA reads auth mode at runtime instead of build-time `VITE_*`.

**Architecture:** All auth verification funnels through one seam, `verifyToUid()` in `apps/api/src/middleware/auth.ts`, and token issuance through the `/auth/*` routes. We extract an `IdentityProvider` interface with three implementations (Firebase, Local, OIDC), selected by `AUTH_MODE` (`firebase` default for cloud, `local` for self-host). Everything downstream keys on `User.authSubjectId` (already provider-agnostic; `UID_PATTERN` already allows 128-char subjects), so the User lookup and the ALS tenant binding are untouched. The local provider hashes with argon2id (`@node-rs/argon2`, prebuilt, no node-gyp), signs sessions with `jose` HS256 using an instance signing key sourced from the vault (`writeSecret`/`readSecret`), and writes a `local:<uuid>` subject.

**Tech Stack:** Fastify v5, Prisma + pgvector, `jose@^4` (already a dep), `@node-rs/argon2` (new), `@fastify/cookie` (already a dep), Infisical vault (`packages/vault`), zod.

---

## Scope & boundaries

- **In:** IdentityProvider interface + Firebase/Local/OIDC providers; `AUTH_MODE` selection; `LocalCredential` model + migration; `POST /auth/local/login`; vault-sourced session signing key; refactor of `verifyToUid` + `session.ts` + `signup.ts` to go through the seam; `GET /config` runtime-config endpoint; `apps/web` reads `/config` for auth mode.
- **Out (later stages):** the hardened bootstrap surface + one-time token + first-admin gating (S2 — here we expose only a guarded internal `createLocalAdmin()` seam with NO route and NO default admin); the console app (S6); the inference guard (S3). 
- **Invariant:** the existing `apps/api/test/auth/` suite and `apps/web` Firebase login must stay green. Firebase remains the default when `AUTH_MODE` is unset.

## Files

| Action | Path | Responsibility |
|--------|------|----------------|
| Create | `apps/api/src/auth/identity-provider.ts` | The `IdentityProvider` interface + shared types (`VerifiedSubject`, `VerifyResult`, `AuthMode`). |
| Create | `apps/api/src/auth/auth-mode.ts` | `resolveAuthMode()` from env (`AUTH_MODE`), default `firebase`. |
| Create | `apps/api/src/auth/firebase-provider.ts` | `FirebaseIdentityProvider` wrapping `lib/firebase-admin.ts` (verify id token / session cookie / create session cookie). Behavior-identical to today. |
| Create | `apps/api/src/auth/session-key.ts` | `getSessionSigningKey()`: read instance signing key from vault, generate+persist on first use. |
| Create | `apps/api/src/auth/local-provider.ts` | `LocalIdentityProvider`: argon2id verify, jose HS256 sign/verify of the `__session` value, `createLocalAdmin()` seam. |
| Create | `apps/api/src/auth/oidc-provider.ts` | `OidcIdentityProvider`: `jose` `createRemoteJWKSet` + `jwtVerify` against `OIDC_ISSUER`. |
| Create | `apps/api/src/auth/provider-registry.ts` | `getIdentityProvider()`: lazily build + cache the provider for the resolved `AUTH_MODE`. |
| Modify | `apps/api/src/middleware/auth.ts` | `verifyToUid()` delegates to the selected provider instead of calling `getFirebaseAuth()` directly. |
| Modify | `apps/api/src/routes/auth/session.ts` | Issue the session via the selected provider (Firebase cookie today; local signed token in local mode). |
| Modify | `apps/api/src/routes/auth/signup.ts` | Verify the id token via the selected provider (no behavior change in firebase mode). |
| Create | `apps/api/src/routes/auth/local-login.ts` | `POST /auth/local/login` (email+password → argon2id verify → signed `__session` cookie). Registered only relevant in local mode but always mounted (returns 404/400 in firebase mode). |
| Modify | `apps/api/src/routes/auth/index.ts` | Register the local-login route. |
| Create | `apps/api/src/routes/config.ts` | `GET /config` (authRequired:false) → `{ authMode, publicBaseUrl, inferenceMode }`. |
| Modify | `apps/api/src/index.ts` | Mount `GET /config`. |
| Modify | `packages/database/prisma/schema.prisma` | Add `LocalCredential` model + relation on `User`. |
| Create | `packages/database/prisma/migrations/<ts>_local_credential/migration.sql` | The additive table. |
| Modify | `apps/web/src/services/...` (auth client) | Fetch `/config`; in `authMode=local` use the password login flow; else keep Firebase. |
| Modify | `apps/api/package.json` | Add `@node-rs/argon2`. |
| Create | tests under `apps/api/test/auth/` | Per task below. |

---

## Task 0: Dependency + module scaffold

**Files:** Modify `apps/api/package.json`; create empty `apps/api/src/auth/` dir.

- [ ] **Step 1:** Add the dep. Run in the worktree:
```bash
cd apps/api && npm install @node-rs/argon2@^2
```
- [ ] **Step 2:** Verify it imports (no node-gyp build):
```bash
node -e "const a=require('@node-rs/argon2'); console.log(typeof a.hash, typeof a.verify)"
```
Expected: `function function`
- [ ] **Step 3:** Commit.
```bash
git add apps/api/package.json package-lock.json && git commit -m "build(api): add @node-rs/argon2 for local auth"
```

## Task 1: IdentityProvider interface + AuthMode

**Files:** Create `apps/api/src/auth/identity-provider.ts`, `apps/api/src/auth/auth-mode.ts`; Test `apps/api/test/auth/auth-mode.unit.test.ts`.

- [ ] **Step 1: Failing test** (`auth-mode.unit.test.ts`):
```ts
import { describe, it, expect, afterEach } from "vitest";
import { resolveAuthMode } from "../../src/auth/auth-mode.js";

describe("resolveAuthMode", () => {
  const prev = process.env["AUTH_MODE"];
  afterEach(() => { if (prev === undefined) delete process.env["AUTH_MODE"]; else process.env["AUTH_MODE"] = prev; });
  it("defaults to firebase when unset", () => { delete process.env["AUTH_MODE"]; expect(resolveAuthMode()).toBe("firebase"); });
  it("reads local", () => { process.env["AUTH_MODE"] = "local"; expect(resolveAuthMode()).toBe("local"); });
  it("reads oidc", () => { process.env["AUTH_MODE"] = "oidc"; expect(resolveAuthMode()).toBe("oidc"); });
  it("throws on an unknown value", () => { process.env["AUTH_MODE"] = "nope"; expect(() => resolveAuthMode()).toThrow(); });
});
```
- [ ] **Step 2:** Run → FAIL (module missing). `npx vitest run apps/api/test/auth/auth-mode.unit.test.ts`
- [ ] **Step 3: Implement** `identity-provider.ts`:
```ts
// The provider-agnostic auth seam. A provider verifies an inbound credential to a stable
// subject string (written to User.authSubjectId) and, where it issues sessions, mints the
// __session cookie value. Downstream code keys only on `subject`.
export type AuthMode = "firebase" | "local" | "oidc";
export type CredentialSource = "bearer" | "cookie";
export type VerifyOk = { ok: true; subject: string };
export type VerifyErr = { ok: false; error: string };
export type VerifyResult = VerifyOk | VerifyErr;

export interface IdentityProvider {
  readonly mode: AuthMode;
  /** Verify a Bearer token or __session cookie to a stable subject, or return an error message (never thrown to the client). */
  verify(credential: string, source: CredentialSource): Promise<VerifyResult>;
}
```
And `auth-mode.ts`:
```ts
import type { AuthMode } from "./identity-provider.js";
const MODES: readonly AuthMode[] = ["firebase", "local", "oidc"];
export function resolveAuthMode(): AuthMode {
  const raw = process.env["AUTH_MODE"]?.trim();
  if (!raw) return "firebase";
  if ((MODES as readonly string[]).includes(raw)) return raw as AuthMode;
  throw new Error(`Invalid AUTH_MODE="${raw}" (expected one of: ${MODES.join(", ")})`);
}
```
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit. `feat(api): identity-provider seam + auth-mode resolver`

## Task 2: FirebaseIdentityProvider (behavior-identical wrap)

**Files:** Create `apps/api/src/auth/firebase-provider.ts`; Test `apps/api/test/auth/firebase-provider.unit.test.ts` (stub `getFirebaseAuth`).

- [ ] **Step 1: Failing test** — assert `verify(token,"bearer")` calls `verifyIdToken` and returns `{ok:true,subject:uid}`; `verify(cookie,"cookie")` in non-emulator calls `verifySessionCookie`; a thrown verify becomes `{ok:false,error}`. Mirror the branch logic already in `middleware/auth.ts` `verifyToUid`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement** — move the existing `verifyToUid` Firebase branch verbatim into `FirebaseIdentityProvider.verify`, including the `FIREBASE_AUTH_EMULATOR_HOST` cookie branch. `mode="firebase"`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit.

## Task 3: Vault-sourced session signing key

**Files:** Create `apps/api/src/auth/session-key.ts`; Test `apps/api/test/auth/session-key.unit.test.ts` (mock `@connectai/vault` `readSecret`/`writeSecret`).

- [ ] **Step 1: Failing test** — first call with no stored secret generates a 32-byte key, persists via `writeSecret("selfhost_session_signing_key", <base64>)`, returns a `Uint8Array`; second call reads the stored value and does NOT regenerate; the key is never logged.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement:**
```ts
import { randomBytes } from "node:crypto";
import { readSecret, writeSecret } from "@connectai/vault";
const KEY_NAME = "selfhost_session_signing_key";
let cached: Uint8Array | null = null;
export async function getSessionSigningKey(): Promise<Uint8Array> {
  if (cached) return cached;
  try {
    const stored = await readSecret(KEY_NAME);
    if (stored) { cached = Buffer.from(stored, "base64"); return cached; }
  } catch { /* not found → generate below */ }
  const key = randomBytes(32);
  await writeSecret(KEY_NAME, key.toString("base64"));
  cached = new Uint8Array(key);
  return cached;
}
export function __resetSessionKeyCacheForTest(): void { cached = null; }
```
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit.

## Task 4: LocalIdentityProvider (argon2id + jose HS256 session)

**Files:** Create `apps/api/src/auth/local-provider.ts`; Test `apps/api/test/auth/local-provider.unit.test.ts`.

- [ ] **Step 1: Failing tests:**
  - `hashPassword` + `verifyPassword` round-trip; a wrong password fails; the hash string starts with `$argon2id$`.
  - `issueSession(subject)` returns a jose HS256 JWT; `verify(token,"cookie")` returns `{ok:true,subject}`; a tampered token → `{ok:false}`; an expired token → `{ok:false}`.
  - `verify(_, "bearer")` with a non-JWT → `{ok:false}` (no throw to client).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement** (argon2id params: memoryCost 19456 KiB, timeCost 2, parallelism 1 — OWASP minimum; session TTL 5 days to match `session.ts`):
```ts
import { hash, verify as argonVerify } from "@node-rs/argon2";
import { SignJWT, jwtVerify } from "jose";
import { getSessionSigningKey } from "./session-key.js";
import type { IdentityProvider, VerifyResult, CredentialSource } from "./identity-provider.js";

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const SESSION_TTL_S = 60 * 60 * 24 * 5;

export async function hashPassword(pw: string): Promise<string> { return hash(pw, ARGON); }
export async function verifyPassword(hashStr: string, pw: string): Promise<boolean> {
  try { return await argonVerify(hashStr, pw); } catch { return false; }
}
export async function issueSession(subject: string): Promise<string> {
  const key = await getSessionSigningKey();
  return new SignJWT({ sub: subject }).setProtectedHeader({ alg: "HS256" })
    .setIssuedAt().setExpirationTime(`${SESSION_TTL_S}s`).sign(key);
}
export class LocalIdentityProvider implements IdentityProvider {
  readonly mode = "local" as const;
  async verify(credential: string, _source: CredentialSource): Promise<VerifyResult> {
    try {
      const key = await getSessionSigningKey();
      const { payload } = await jwtVerify(credential, key, { algorithms: ["HS256"] });
      if (typeof payload.sub !== "string") return { ok: false, error: "no subject" };
      return { ok: true, subject: payload.sub };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "verify failed" }; }
  }
}
export const SESSION_TTL_SECONDS = SESSION_TTL_S;
```
- [ ] **Step 4:** Run → PASS. **Step 5:** Commit.

## Task 5: LocalCredential model + migration

**Files:** Modify `packages/database/prisma/schema.prisma`; create migration; Test `packages/database/test/local-credential.integration.test.ts` (or extend an existing integration test that has a DB).

- [ ] **Step 1:** Add to schema (place near `model User`):
```prisma
model User {
  // ...existing fields...
  localCredential LocalCredential?
}

/// Self-host first-party credential for a User (AUTH_MODE=local). Holds an argon2id hash, never
/// plaintext. `email` is the login handle (mirrors User.email). One per user. Cloud (firebase)
/// instances simply have no rows here. Privacy: hash + email are account-identity, not a forbidden raw value.
model LocalCredential {
  id           String   @id @default(cuid())
  userId       String   @unique
  email        String   @unique
  passwordHash String
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
}
```
- [ ] **Step 2:** Generate the migration (DB up via `dev:stack` or a throwaway pg):
```bash
cd packages/database && npx prisma migrate dev --name local_credential --create-only
```
- [ ] **Step 3:** Review the generated SQL is purely additive (CREATE TABLE + unique indexes, no destructive ALTER). Hand-confirm no spurious `DROP INDEX "embedding_vector_hnsw"` line (the repo's known Prisma/pgvector drift — remove it if Prisma re-emits it, per existing migration comments).
- [ ] **Step 4:** `npx prisma generate`; write/run the integration test (create a User + LocalCredential, read it back, assert unique on email).
- [ ] **Step 5:** Commit.

## Task 6: OidcIdentityProvider

**Files:** Create `apps/api/src/auth/oidc-provider.ts`; Test `apps/api/test/auth/oidc-provider.unit.test.ts` (mock JWKS).

- [ ] **Step 1: Failing test** — `verify(idToken,"bearer")` against a mocked `createRemoteJWKSet` returns `{ok:true,subject:"oidc:<iss>:<sub>"}`; bad signature / wrong issuer / wrong audience → `{ok:false}`.
- [ ] **Step 2:** FAIL. **Step 3: Implement** using `jose` `createRemoteJWKSet(new URL(OIDC_JWKS_URI))` + `jwtVerify(token, jwks, { issuer: OIDC_ISSUER, audience: OIDC_AUDIENCE })`; subject = `oidc:${iss}:${sub}` (stable, namespaced). Read `OIDC_ISSUER`/`OIDC_JWKS_URI`/`OIDC_AUDIENCE` from env. **Step 4:** PASS. **Step 5:** Commit.

## Task 7: Provider registry + wire verifyToUid

**Files:** Create `apps/api/src/auth/provider-registry.ts`; Modify `apps/api/src/middleware/auth.ts`; Test `apps/api/test/auth/provider-registry.unit.test.ts` + keep existing `middleware/auth` tests green.

- [ ] **Step 1: Failing test** — `getIdentityProvider()` returns a Firebase provider when `AUTH_MODE` unset, Local when `local`, Oidc when `oidc`; cached across calls.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** registry (lazy switch on `resolveAuthMode()`), then refactor `verifyToUid` in `middleware/auth.ts` to:
```ts
const provider = getIdentityProvider();
const res = await provider.verify(credential, source);
return res.ok ? { uid: res.subject } : { error: res.error };
```
Keep the surrounding `UID_PATTERN` check, the swallow-to-401, and the server-side failure logging UNCHANGED.
- [ ] **Step 4:** Run the FULL existing auth suite → all green (firebase mode unchanged). `npx vitest run apps/api/test/auth`
- [ ] **Step 5:** Commit.

## Task 8: POST /auth/local/login + first-admin seam

**Files:** Create `apps/api/src/routes/auth/local-login.ts`; Modify `apps/api/src/routes/auth/index.ts`; Test `apps/api/test/auth/local-login.integration.test.ts`.

- [ ] **Step 1: Failing tests:**
  - In `AUTH_MODE=local`: POST `/auth/local/login` with a valid email+password (seeded `LocalCredential`) → 200, sets an httpOnly `__session` cookie (sameSite lax, secure when not emulator), and a subsequent authed GET with that cookie resolves the user.
  - Wrong password → 401 generic envelope (no leak of which factor failed).
  - Unknown email → 401 (same shape; do a dummy argon2 verify to avoid a timing oracle).
  - In `AUTH_MODE=firebase`: the route returns 404/`not_found` (local login disabled).
  - After N failed attempts within the window → 429 `rate_limited` (simple per-email in-memory throttle; document that durable lockout is a follow-up).
- [ ] **Step 2:** FAIL.
- [ ] **Step 3: Implement** the route (zod `{ email, password }`, `authRequired:false`, set cookie exactly like `session.ts` using `issueSession(user.authSubjectId)`), and an internal `createLocalAdmin({ email, password, workspaceName })` in `local-provider.ts` that, in a transaction, creates `Workspace` + `User{ role:OWNER, authSubjectId: "local:"+uuid }` + `LocalCredential{ email, passwordHash }`. NO route calls `createLocalAdmin` yet (S2 gates it); export it for S2 + tests only.
- [ ] **Step 4:** PASS; re-run full `apps/api/test/auth`. **Step 5:** Commit.

## Task 9: Issue session through the provider (session.ts / signup.ts)

**Files:** Modify `apps/api/src/routes/auth/session.ts`, `apps/api/src/routes/auth/signup.ts`; extend existing session/signup tests.

- [ ] **Step 1: Failing test** — in `AUTH_MODE=firebase` both routes behave EXACTLY as today (existing tests still pass, add an explicit assertion). In `AUTH_MODE=local`, `POST /auth/session` is a no-op/404 (local clients use `/auth/local/login`), and `POST /auth/signup` is disabled (self-host provisioning is the bootstrap path, S2).
- [ ] **Step 2:** FAIL. **Step 3:** Guard both routes on `resolveAuthMode()==="firebase"`; otherwise return `not_found`. Leave the firebase code path byte-identical. **Step 4:** PASS (full auth suite). **Step 5:** Commit.

## Task 10: GET /config runtime-config endpoint

**Files:** Create `apps/api/src/routes/config.ts`; Modify `apps/api/src/index.ts`; Test `apps/api/test/auth/config.integration.test.ts`.

- [ ] **Step 1: Failing test** — `GET /config` (no auth) → 200 `{ authMode, publicBaseUrl, inferenceMode }` where `authMode=resolveAuthMode()`, `publicBaseUrl=process.env.PUBLIC_BASE_URL ?? WEB_ORIGIN`, `inferenceMode = process.env.COBRAIN_INFERENCE_PROVIDER==="ollama" ? "local" : "hosted"`. No secrets in the body.
- [ ] **Step 2:** FAIL. **Step 3:** Implement the route (`authRequired:false`), mount in `index.ts`. **Step 4:** PASS. **Step 5:** Commit.

## Task 11: apps/web reads /config (no Firebase regression)

**Files:** Modify the web auth bootstrap (`apps/web/src/services/*` / the auth context) + an auth-flow test if present.

- [ ] **Step 1:** On app load, fetch `GET /config`. If `authMode==="firebase"` (default), keep the existing Firebase sign-in flow UNCHANGED. If `authMode==="local"`, render a password login form that POSTs `/auth/local/login` and relies on the `__session` cookie (no Firebase SDK init). Gate Firebase SDK initialization behind `authMode==="firebase"` so a self-host build needs no Firebase config.
- [ ] **Step 2:** Prove the cloud path is unchanged: existing web build + any auth test green; manual smoke in firebase/emulator mode still logs in.
- [ ] **Step 3:** Commit.

## Task 12: End-to-end local-login integration (no Firebase)

**Files:** Test `apps/api/test/auth/local-e2e.integration.test.ts`.

- [ ] **Step 1:** With `AUTH_MODE=local` and NO Firebase env set: seed an admin via `createLocalAdmin`; `POST /auth/local/login`; use the returned cookie to GET a protected route → 200 with the right `{userId, workspaceId}`; an unauthenticated GET → 401; a mutating POST with only the cookie → 401 (CSRF gate still holds; local clients send the Bearer if needed — assert the documented behavior). 
- [ ] **Step 2:** Run → PASS. **Step 3:** Commit.

---

## Proof in the running app (VERIFICATION_PLAN S1)

Boot the stack with self-host auth and NO Firebase:
```bash
# from the worktree root
AUTH_MODE=local npm run dev:stack      # postgres/pgvector + infisical + (ollama) + api + web
```
1. Seed the first admin through the internal seam (a one-off script invoking `createLocalAdmin`), since the route is S2-gated:
```bash
node apps/api/scripts/seed-local-admin.mjs --email admin@example.com --password 'correct horse battery staple'
```
2. `curl -i -c jar localhost:4000/auth/local/login -d '{"email":"admin@example.com","password":"correct horse battery staple"}' -H 'content-type: application/json'` → 200 + `set-cookie: __session=...; HttpOnly`.
3. `curl -i -b jar localhost:4000/brain/entities` → 200 (authorized). `curl -i localhost:4000/brain/entities` → 401.
4. `curl -s localhost:4000/config` → `{"authMode":"local",...}`; flip `AUTH_MODE` unset and re-curl → `"firebase"` (runtime, no rebuild).
5. Show the stored hash starts with `$argon2id$` (DB query) and the signing key lives in Infisical (vault read), not in any env file or log.
6. **Independent cross-check:** decode the `__session` JWT header (`alg:HS256`) and confirm its `sub` matches the seeded user's `authSubjectId` (`local:<uuid>`) via a direct DB query.
7. **Regression:** start once in firebase/emulator mode (`AUTH_MODE` unset) and confirm the existing emulator login still works (web + `/auth/session`).

Capture each command's output into the PR description.

## Gates before PR

- `npx vitest run apps/api/test/auth` and the full `apps/api` + `packages/database` suites green; `npm run typecheck && npm run lint && npm run openapi:check` green (the new `/config`, `/auth/local/login` go into the OpenAPI doc).
- `/review` → ZERO findings at every severity (loop with `/addressReview`).
- `/cso` on the auth+session surface → zero Critical/High (argon2id params, cookie flags, dummy-verify timing, rate-limit, signing-key provenance, no-default-admin, no secret in logs).

## Open decisions resolved for this stage (no need to ask)
- Hash: argon2id via `@node-rs/argon2` (prebuilt, Docker-friendly) at OWASP-min params.
- Session: `jose` HS256 signed token in the `__session` cookie, TTL 5 days (matches `session.ts`).
- Signing key: instance-level Infisical secret `selfhost_session_signing_key`, generated on first use.
- Subject namespace: `local:<uuid>`, `oidc:<iss>:<sub>`.
- Local login route disabled (404) outside `AUTH_MODE=local`; `/auth/session` + `/auth/signup` disabled outside firebase mode.
- Durable account lockout is a documented follow-up; v1 ships an in-memory per-email throttle (429).
