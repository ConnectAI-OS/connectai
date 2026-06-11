# Stage S9 plan: Day-2 config editing (TASK-21, REQ-U1 "config is not write-once")

_Owner: Engineering. Worktree `stage/s9-day2`. Builds on S6 (console shell), S7 (wizard), S8 (operator pages)._

## Goal

Prove "config is not write-once": after first-run, an operator changes a real runtime value
through the console and the change takes effect with no rebuild/redeploy. The bounded, honest
proof is the **admin password change**: a value that genuinely IS runtime-editable. Env-pinned
values (auth mode, inference provider, public base URL) are shown read-only with a truthful note
that they live in compose/.env and require a redeploy. This frames day-2 honestly: not everything
is runtime-editable, but the password is, and the surface is there.

## Scope (bounded)

### 1. Backend: POST /auth/local/password (authRequired:true)

New route `apps/api/src/routes/auth/local-password.ts`, registered in the auth barrel.

- Body `{ currentPassword, newPassword }` (zod, bounds mirror local-login: `currentPassword`
  min 1 max 1024; `newPassword` min 8 max 1024). 400 validation_failed on a malformed/short body.
- `resolveAuthMode() !== "local"` -> 404 not_found (a cloud instance has no password endpoint),
  guarded FIRST before any body parse, matching local-login.
- `authRequired:true`: the auth hook resolves `request.auth.userId` (the signed __session cookie).
  No auth -> 401 via the hook (no route code).
- Load the user's `LocalCredential` by `userId`. Verify `currentPassword` with
  `verifyPassword(cred.passwordHash, currentPassword)`. Wrong (or no credential row) -> **401
  generic** `unauthorized` (no factor leak). On success `hashPassword(newPassword)` and
  `update` the `LocalCredential.passwordHash`.
- **Per-user throttle** against current-password brute force: reuse the local-login sliding-window
  pattern, keyed by `userId` (the authed subject), tripping 429 after MAX_FAILURES within WINDOW_MS.
  Bounded map + eviction, a test-only reset + clock seam (so the throttle window-slide is testable),
  identical to local-login.
- Session note: the change does NOT invalidate the existing session (the signing key is unchanged),
  so the operator stays logged in; the proof re-login is a fresh login with the NEW password. (A
  full session-revoke-on-password-change is a documented GA follow-up, like the durable lockout.)
- Response: `{ ok: true, data: { ok: true } }` reusing the `AuthOk` schema.

OpenAPI: register `changeLocalPassword` in `apps/api/src/openapi/registry.ts` (body schema +
200/400/401/404/429), regenerate `openapi.json` + both web clients; `openapi:check` passes.

API tests (`apps/api/test/auth/local-password.integration.test.ts`, modeled on
local-login.integration.test.ts: throwaway pg + migrations + vault mock + createLocalAdmin seed,
driven via app.inject with the login cookie):
- success: change succeeds (200); the OLD password no longer logs in (401), the NEW one does (200),
  and the stored hash changed.
- wrong current -> 401 generic (no leak), hash unchanged.
- too-short new (`< 8`) -> 400 validation_failed.
- unauthenticated (no cookie) -> 401.
- AUTH_MODE=firebase -> 404 not_found.
- throttle: repeated wrong-current attempts for the same user -> 429.

### 2. Frontend: the Settings page (TASK-21)

Replace the `SettingsPage` placeholder (`apps/selfhost-console/src/pages/index.tsx`) with a real
day-2 surface, new feature dir `features/settings/SettingsPage.tsx`, Swiss-grid @connectai/ui MUI
theme, matching the console's existing page register (eyebrow + h1 + body, dense sections).

a. **Change password** form (current, new, confirm):
   - inline validation: new min 8, confirm === new, current non-empty (AuthStep validation register).
   - submit -> `changeLocalPassword({ currentPassword, newPassword })` (new generated client call).
   - states: success (a clear confirmation Alert + cleared fields), error mapping: 401 ->
     "Your current password is incorrect.", 429 -> "Too many attempts...", 400 -> field errors,
     else a plain top-line. role="alert" / role="status" for a11y.
   - mountedRef + AbortController discipline (S7/S8 review): no setState-after-unmount; a busy flag
     double-submit guard.

b. **Instance configuration** read-only section: reads the runtime config from
   `useRuntimeConfig()` (already GET /config) and shows authMode, inferenceMode, publicBaseUrl in a
   dense definition list, with a clear note: these are pinned by your compose/.env and changing them
   requires editing that and redeploying (honest: not runtime-editable; the password IS). This is
   the truthful framing of the day-2 story.

Console tests (`features/settings/SettingsPage.test.tsx`): mock the generated client + a
RuntimeConfigValueProvider; assert validation (short new, confirm mismatch), a successful submit
(success confirmation, client called with the right body), the wrong-current error mapping, and the
read-only config section rendering the three values + the redeploy note.

### 3. Route wiring

Already wired: AppShell nav has Admin -> Settings -> /settings (S6), App.tsx routes
`settings` -> `<SettingsPage/>`. S9 just makes the page real (no route change needed). Update the
barrel doc comment to drop "placeholder".

## Out of scope (honest deferrals)

- Editing env-pinned values at runtime (auth mode, inference provider, base URL): they are
  build/compose-time; the read-only section says so.
- Session revocation on password change; durable account lockout; IP-dimension throttle (all GA
  follow-ups already documented on local-login).
- Editing OAuth connector credentials from Settings (the connect flow on the Connections page
  already owns add/disconnect; re-credentialing is the same flow, not duplicated here).

## Verification (VERIFICATION_PLAN S9: config not write-once)

- root typecheck, console + api builds, eslint, the affected test suites, openapi:check: ALL green.
- LIVE Playwright proof: boot apps/api (AUTH_MODE=local, selfhost, throwaway pg + dev file vault,
  seeded admin), serve the console, log in, go to Settings, CHANGE the password, log out, log in
  with the NEW password (success) AND confirm the OLD password fails. Capture screenshots. This
  proves the runtime change took effect with no rebuild/redeploy.

## Conventions

bundler/extensionless imports, ERROR_CODE/ERROR_MESSAGE/STATUS envelope, the local-login
throttle/length/cookie patterns, the console mountedRef discipline, AUTH_MODE gating, no em dashes.
apps/web + cloud untouched (the new endpoint is local-mode-only and additive).
