# Design: Self-Service Signup

Date: 2026-06-03
Status: Approved (brainstorm), pending implementation plan
Convention: no em dashes (CLAUDE.md). Use commas, colons, periods, or parentheses.

## Problem

ConnectAI has a sign-in surface but no way for a brand-new user to create an account. PRs #61/#62 added Firebase Google sign-in plus an email/password form and `POST /auth/session` (which verifies a Firebase id token and sets the `__session` cookie). None of that provisions application state: `POST /auth/session` never creates a `User` or `Workspace` row.

The API auth middleware (`apps/api/src/middleware/auth.ts`) looks up the user by `prisma.user.findUnique({ where: { authSubjectId: uid } })` and returns 401 when no row exists. So a new identity authenticates in Firebase, gets a session cookie, navigates to `/dashboard`, and is bounced back to `/login` because there is no `User`/`Workspace`. The email/password "create account if missing" path in `AuthContext` only works against the Firebase emulator in dev.

The missing link is provisioning: turning a fresh Firebase identity into a `User` + `Workspace`, plus a real signup UI.

## Confirmed current flow (the landing question)

A brand-new workspace has no `Subscription` row. `getBillingStatus` (`apps/api/src/lib/billing/status.ts`) returns `entitled: false`, so `RequireSubscription` (`apps/web/src/components/RequireSubscription.tsx`) redirects to `/billing`. The 14-day trial is not auto-created; it starts via Stripe Checkout (card up front), which reads the workspace OWNER's email (`apps/api/src/lib/billing/checkout.ts`). The intended new-user path is therefore:

> sign up -> `User` + `Workspace` provisioned (OWNER email set) -> land on `/dashboard` -> `RequireSubscription` redirects to `/billing` -> start trial -> core surface unlocks.

Landing on `/billing` after signup is correct existing behavior, not a dead end. Provisioning is the only missing piece, and it must set `User.email` so checkout can prefill the customer.

## Reference mapping

- crew-workforce is the close match (same stack: Firebase + Prisma + a `Workspace` model). Its `provisionWorkspace` server action (verify token, idempotent check by firebase uid, email-collision guard, atomic create) is the pattern we port. Its `/signup` page (workspace-name field, friendly Firebase error mapping) is the UI we mirror.
- FairShareEstate is Firestore-based with no Prisma User table, so it is not directly portable. Its value (password reset, email verification, terms gate) is explicitly out of scope for this pass.

## Schema facts that shape the design

From `packages/database/prisma/schema.prisma`:

- `User.authSubjectId` is `@unique`; `User` also has `@@unique([id, workspaceId])` and `@@index([workspaceId])`.
- `User.email` is NOT unique. The email-collision guard must use `findFirst`, not a unique lookup.
- There is no Team model. Unlike crew, signup does not create a default team. It creates `Workspace` + `User(role: OWNER)` only.
- `Workspace` has `name` (required) plus optional budget fields and relations. Only `name` is set at signup.

## Decisions (resolved during brainstorm)

1. Provisioning model: a dedicated `POST /auth/signup` endpoint plus a `/signup` page (crew style). `POST /auth/session` stays unchanged; no lazy provisioning in the session path.
2. Scope: core signup only. No password reset, email verification, or terms gate.
3. Google on the signup page provisions a workspace immediately (both the email/password path and the Google path call `/auth/signup`; the workspace-name field feeds both).
4. While wiring the shared error map, fix the existing login page Google bug: its success handler navigates to `/` instead of `/dashboard`. Change it to `/dashboard` for parity with email/password sign-in.

## Design

### 1. API: `POST /auth/signup`

New route file `apps/api/src/routes/auth/signup.ts`, registered the same way as `session.ts` (raw Fastify route on the instance, `config.authRequired: false`, reusing `ERROR_CODE` / `ERROR_MESSAGE` / `STATUS` from `apps/api/src/constants.ts`).

Body schema (zod): `{ idToken: z.string().min(1), workspaceName: z.string().trim().max(120).optional() }`.

Handler logic:

1. Validate body. Invalid -> 400 validation envelope (mirror session.ts shape).
2. `getFirebaseAuth().verifyIdToken(idToken)` -> `{ uid, email, name }`. On throw -> 401 unauthorized envelope (no leak), same as session.ts.
3. Idempotent guard: `prisma.user.findUnique({ where: { authSubjectId: uid } })`. If found, return `{ ok: true, data: { ok: true } }` immediately (re-signup, or Google on an already-provisioned identity, is a no-op, never an error).
4. Email-collision guard: if `email` is present, `prisma.user.findFirst({ where: { email } })`. If a row exists with a different `authSubjectId` -> 409 conflict envelope with a clear message ("This email is already registered. Please sign in."). Defensive, since Firebase can collide email across providers.
5. Atomic create in `prisma.$transaction`: create `Workspace { name }`, then `User { workspaceId, authSubjectId: uid, email: email ?? "", role: "OWNER" }`. Workspace name resolution order: `workspaceName` (trimmed, non-empty) -> derived from the email local-part (for example `jane@acme.com` -> `Jane`, capitalized, best-effort) -> `"My workspace"`.
6. Return `{ ok: true, data: { ok: true } }`.

The endpoint does NOT set the session cookie (that remains `POST /auth/session`) and does NOT create a `Subscription` (the trial starts at `/billing`, by design).

Privacy note: the only durable values written are `Workspace.name` and `User.email` plus the opaque `authSubjectId`. `User.email` is owner account-identity (already stored for the seeded owner and required by checkout), not provider-derived brain content, so it is outside the `.claude/rules/database.md` forbidden-fields scope. No raw provider bodies, names, or message content are involved.

### 2. Web: AuthContext signup methods

`apps/web/src/context/AuthContext.tsx` gains two methods on `AuthContextValue`, alongside `signIn` / `signInWithGoogle`:

- `signUp(email, password, workspaceName): Promise<void>`: `createUserWithEmailAndPassword(auth, email, password)` -> `provision(workspaceName)` -> `establishSession()`.
- `signUpWithGoogle(workspaceName?): Promise<void>`: `signInWithPopup(auth, googleProvider)` -> `provision(workspaceName)` -> `establishSession()`.

A private `provision(workspaceName?)` helper mints the current id token and calls the generated `createSignup({ idToken, workspaceName })` client (produced by the API codegen step, the same mechanism that yields `createSession`). The existing `establishSession()` (which calls `createSession` to set the cookie and flips status to authenticated) is reused unchanged. Provision runs before `establishSession` so the `User` row exists before the SPA hits any gated read.

### 3. Web: SignupPage at `/signup`

New `apps/web/src/features/auth/SignupPage.tsx`, mirroring `LoginPage`'s MUI Paper layout and voice ("connecting, not configuring").

- Fields: Workspace name (text), Email (email), Password (password, min 8). Plus a "Continue with Google" button above the divider (crew layout). Both the submit button and the Google button use the workspace-name field value.
- States: `busy` and `error`, same pattern as LoginPage. Errors run through the shared error map (section 4).
- Already-authenticated guard: `if (status === "authenticated") return <Navigate to="/dashboard" replace />` (same as LoginPage).
- Success (either path): `navigate("/dashboard", { replace: true })`. RequireSubscription then routes a brand-new workspace to `/billing` to start the trial.
- Cross-link: "Already have an account? Sign in" -> `/login`.

### 4. Web: shared Firebase error map

New small util `apps/web/src/features/auth/authErrors.ts` exporting `firebaseAuthMessage(err: unknown): string | null`. Returns a friendly message for known codes (`auth/email-already-in-use`, `auth/weak-password`, `auth/invalid-email`, `auth/invalid-credential`, `auth/wrong-password`, `auth/user-not-found`, `auth/too-many-requests`) and `null` for popup-cancelled codes (`auth/popup-closed-by-user`, `auth/cancelled-popup-request`) so callers can stay silent. Default fallback message for unknown errors.

Used by SignupPage and by LoginPage (LoginPage currently shows raw `err.message`; switching it to the shared map is a targeted improvement).

### 5. Web: router and login cross-link

- `apps/web/src/App.tsx`: add `{ path: "/signup", element: <SignupPage /> }` as a public sibling of `/login`.
- `LoginPage.tsx`: add "Need an account? Sign up" link to `/signup`; switch its `error` rendering to the shared error map; change the Google success navigation from `/` to `/dashboard`.

## Testing (TDD)

API (`apps/api`):

- Happy path: valid token + workspace name creates exactly one `Workspace` and one `User(role: OWNER, authSubjectId, email)`; response `{ ok: true }`.
- Idempotent: a second call with the same uid creates no new rows and returns `{ ok: true }`.
- Email collision: a second uid with an email already held by a different user returns 409.
- Bad token: `verifyIdToken` throw returns 401 with the no-leak envelope.
- Name derivation: omitted/blank `workspaceName` derives from the email local-part, then falls back to `"My workspace"`.

Web (`apps/web`):

- SignupPage renders the three fields plus the Google button; submitting calls `signUp(email, password, workspaceName)`; on resolve it navigates to `/dashboard`.
- Error map: a thrown `auth/email-already-in-use` surfaces the friendly string; a popup-cancelled code surfaces nothing.

## Out of scope

Password reset, email verification, terms-acceptance gate (FairShareEstate patterns). Recorded as future extensions, not built in this pass.

## Known limitations and follow-ups (from code review)

These were surfaced by the security and correctness review of the implementation and deliberately deferred, because fixing them either collides with the "core signup only" scope above or needs infrastructure the repo does not have yet. They are recorded here so they are decisions, not accidents.

- No `email_verified` enforcement. The route trusts `decoded.email` from a verified token but does not require `email_verified === true`. For the email/password provider Firebase issues a valid token with `email_verified=false` before verification, so an unverified email can pre-claim an address (a soft account-squatting / billing-email integrity gap). Fully closing this requires the email-verification flow, which is out of scope. Federated Google tokens already carry `email_verified=true`.
- No rate limiting on the public write path. `POST /auth/signup` is `authRequired:false` and creates rows guarded only by `verifyIdToken`. There is no rate-limit infrastructure in the API yet (the sibling public route `/tool-requests` has the same acknowledged gap). Before GA, gate the unauthenticated write routes (`/auth/signup`, `/auth/session`, `/tool-requests`) with a per-IP throttle. `ERROR_CODE.rateLimited` / `STATUS.tooManyRequests` already exist.
- Email-existence is observable (enumeration oracle). The 409 "This email is already registered" is a deterministic signal on an unauthenticated route. The friendly message is intentional UX (the client surfaces it too), accepted as a tradeoff; rate limiting (above) makes bulk enumeration expensive.
- Email-collision guard is best-effort. `User.email` is not unique, so two different uids signing up with the same email concurrently can both insert (the `authSubjectId` unique constraint does not cover this). The same-uid race is handled (P2002 caught, recovered to an idempotent 200 or 409). A durable fix would add a unique constraint on `User.email` plus a migration.

## Implementation notes (resolved during build)

- Provisioning needs the `PrismaClient`, so `registerAuthRoutes(app, prisma)` and `registerSignupRoute(app, prisma)` thread it through (matching the existing `registerToolRequestRoutes(app, prisma)` pattern). `/auth/session` and `/auth/signout` are unchanged.
- The signup route is also registered in `apps/api/src/openapi/registry.ts` (operationId `createSignup`), which is how the generated web client gains `createSignup`. Regenerate with `npm run openapi`; `npm run openapi:check` gates it.
- Self-heal: `signIn` and `signInWithGoogle` in `AuthContext` call the idempotent `provision()` before `establishSession()`, so an identity whose signup provision failed mid-flight (Firebase user exists, no DB row) recovers on next sign-in instead of 401-looping. This uses the dedicated `/auth/signup` endpoint idempotently; it is not lazy provisioning folded into `/auth/session`.

## Affected files

- New: `apps/api/src/routes/auth/signup.ts`, `apps/web/src/features/auth/SignupPage.tsx`, `apps/web/src/features/auth/authErrors.ts`, plus tests.
- Edited: API route registration (wherever `registerSessionRoute` is wired), `apps/web/src/context/AuthContext.tsx`, `apps/web/src/features/auth/LoginPage.tsx`, `apps/web/src/App.tsx`, and the generated API client (via codegen).
