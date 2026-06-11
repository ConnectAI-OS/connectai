# S9 live proof: config is not write-once (TASK-21)

Live end-to-end on a real running stack (throwaway pgvector pg + dev file-vault + apps/api in
AUTH_MODE=local/self-host + the built console served via vite preview), driven with Playwright. No
rebuild or redeploy happened between the change and the re-login: the same API process served all
requests.

## Steps proven

1. Seeded a first admin (`admin@example.com` / `original-password-123`) via the internal
   `createLocalAdmin` seam. API booted; `GET /config` -> `authMode: local`.
2. Logged into the console with the OLD password -> reached the operator console (`/health`).
3. Opened Settings (`s9-settings-page.png`): the change-password form + the read-only Instance
   configuration section (auth mode / inference / public base URL) with the env-pinned redeploy note.
4. Changed the password to `brand-new-password-456` -> clear success confirmation
   (`s9-password-changed-success.png`).
5. Signed out, then attempted the OLD password -> rejected (stayed on /login).
6. Signed in with the NEW password -> reached the operator console again
   (`s9-relogin-new-password.png`).

## Direct API confirmation (same running process, no restart)

```
POST /auth/local/login  original-password-123  -> 401   (old password no longer valid)
POST /auth/local/login  brand-new-password-456 -> 200   (new password in effect)
```

This is the "config is not write-once" promise: a real runtime configuration value (the admin
password) was changed through the console and took effect immediately, with no `.env` edit and no
redeploy.

## Screenshots

- `s9-settings-page.png` - the day-2 Settings surface (change-password + read-only config note).
- `s9-password-changed-success.png` - the success confirmation after the change.
- `s9-relogin-new-password.png` - the console after re-login with the NEW password.
