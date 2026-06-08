# F4: Connection Model + OAuth State + Gmail OAuth

> Foundation-lift stage F4. Self-contained. Lifts predecessor's hardened OAuth state codec, Gmail OAuth token mechanics, and pure Gmail read/send mechanics into a new `@connectai/connections` package; reconciles the brain schema's connection model with predecessor's `ProviderConnection`/`ProviderAccount` shape; and rebuilds predecessor's 365-line Next.js callback as one generic Fastify handler. First source: Gmail (+ Google Calendar reuses the same Google OAuth client). No em dashes (CLAUDE.md): commas, colons, periods, parentheses.

## Objective

Stand up the connection-and-OAuth spine so a real owner can connect a Google account and ConnectAI can read + send Gmail live.

Concretely:

1. **Schema (`packages/database`).** Reconcile the existing `Connection` / `ConnectionSession` brain models with predecessor's `ProviderConnection` / `ProviderAccount` shape. Add `ProviderConnection`, `ProviderAccount`, an `ExternalProvider` enum (`GMAIL`, `GOOGLE_CALENDAR`), and `ProviderAccountKind` (`GMAIL_MAILBOX`, `GOOGLE_CALENDAR`). Reuse the existing `ConnectionStatus` enum (`NOT_CONNECTED`/`PENDING`/`READY`/`ACTION_REQUIRED`), which already matches the target exactly (drop predecessor's extra `BANNED`).
2. **Library (`packages/connections`, `@connectai/connections`).** Lift the HMAC state codec, `safe-return-to`, `platforms` (Google-only: Gmail + Calendar scopes on one OAuth client), `token-exchange`, `refresh`, `transport` into `src/oauth/`; lift the pure Gmail mechanics (`scopes`, `search`, `thread`, `send`) into `src/gmail/`.
3. **Routes (`apps/api`).** One generic Fastify `authorize` route (mint state, set cookie, redirect to Google) and one generic `callback` route (verify state, exchange code, `writeSecret(cred_<id>)` into the F2 vault storing **only refreshToken + metadata** (D4 raw-ephemeral / no access-token persistence), upsert `ProviderConnection(READY)` + `ProviderAccount`).

The OAuth restricted-scope verification (`gmail.modify`, `gmail.send`, Calendar) is external and has weeks of lead time. The code lands in F4; the Google verification + CASA assessment must start in parallel (see Risks).

## Depends on

- **F2 (vault).** `packages/vault` (`@connectai/vault`) provides `writeSecret(key, value)` / `readSecret(key)` with an AES dev fallback and an Infisical path. F4 stores the credential plaintext (refresh token + metadata JSON) under `cred_<credentialId>`; the DB only ever holds the `credentialId` + non-sensitive metadata (`.claude/rules/database.md` § 5). F2 also adds the `Credential` model + `CredentialType` enum that `ProviderConnection.credentialId` / `ProviderAccount.credentialId` reference.
- **F1 (auth + tenancy scoping).** Routes read `{ userId, workspaceId }` from `request.auth` (the F1 Fastify `onRequest` hook), never from input. The callback resolves `workspaceId` from the verified session AND cross-checks it against the signed state payload (defense in depth). All Prisma writes go through the F1 workspace-scoped extension.
- **D3 (Firebase).** Auth subject is the Firebase user resolved by F1; F4 does not touch auth verification directly, it consumes `request.auth`.
- **D4 (raw-ephemeral).** The vault stores **only** the refresh token + metadata. The access token is deliberately NOT persisted (predecessor's posture): it expires within ~1h and is re-minted per send/read via the refresh grant. No raw mailbox content is durably stored by F4.

## Source files to lift

All predecessor paths are READ-ONLY references. Never modify the `crew-workforce` repo.

| # | Source (crew-workforce) | What | Disposition |
|---|---|---|---|
| 1 | `agent-configuration-service/src/lib/email/oauth/state.ts` | HMAC-SHA256 signed CSRF state codec: TTL, nonce, constant-time compare (`timingSafeEqual`), clock-skew guard. Wire format `<base64url(json)>.<base64url(hmac)>`. | Lift wholesale; swap Next `ResponseCookie` type for `@fastify/cookie`; key off new `OAUTH_STATE_SECRET`. |
| 2 | `.../lib/email/oauth/safe-return-to.ts` | Open-redirect guard: rejects external/protocol-relative/backslash/control-char `returnTo`. Four documented attack vectors. | Lift verbatim; change `DEFAULT` from `/sales` to a ConnectAI default (e.g. `/connections`). |
| 3 | `.../lib/email/oauth/platforms.ts` | Provider config registry (auth/token/profile/send URLs, scopes, client-id/secret env names, authorization params). | Lift + adapt: **drop Outlook**, **add a `google-calendar` entry** (Calendar scopes) sharing the Google OAuth client; rename `gmail` -> keep, drop `CredentialType` import coupling. |
| 4 | `.../lib/email/oauth/token-exchange.ts` | Exchange `authorization_code` -> refresh/access tokens; resolve mailbox from OIDC `id_token` `email` claim (no extra HTTP round-trip). `AppResult` boundary, zod-validated. | Lift the **Gmail/Google** path (`exchangeGmailCode` + `extractEmailFromIdToken`); **drop** `exchangeMicrosoftCode`. |
| 5 | `.../lib/email/oauth/refresh.ts` | RFC 6749 `refresh_token` grant. | Lift `refreshGmailAccessToken`; **drop** the Microsoft refresh (no token rotation needed for Google). |
| 6 | `.../lib/email/oauth/transport.ts` | RFC 822 message build (`buildRfc822Message`: CRLF strip, RFC 2047 encode, multipart/alt) + `sendGmailMessage` (refresh -> POST -> 401-retry). | Lift `buildRfc822Message` + `sendGmailMessage` + helpers (`stripCrLf`, `encodeHeader`); **drop** `sendMicrosoftGraphMessage`. |
| 7 | `.../lib/email/oauth/index.ts` | Barrel re-exports. | Re-create as `src/oauth/index.ts`, Google-only surface. |
| 8 | `.../lib/communication/providers/gmail/scopes.ts` | `GMAIL_OMNICHANNEL_SCOPES`, scope normalization, implied-scope expansion, `hasRequiredGmailOmnichannelScopes`. | Lift verbatim. |
| 9 | `.../lib/communication/providers/gmail/search.ts` | Pure Gmail thread search: query build, header parsing, conversation-summary parse. DI transport + repository ports. | Lift the pure mechanics (`buildGmailConversationSearchQuery`, `parseGmailConversationSummary`, header/date helpers); reshape `LiveConversationSummary` import to a local ConnectAI type. |
| 10 | `.../lib/communication/providers/gmail/thread.ts` | Pure thread fetch + mark-read: base64url body decode, message parse, direction inference. DI ports. | Lift the pure parse mechanics (`parseGmailThread`, `parseGmailMessage`, `extractBodyFromPayload`); reshape thread/message types. |
| 11 | `.../lib/communication/providers/gmail/send.ts` | Reply / new-conversation orchestration over an injected send fn. | Lift the orchestration shape (`sendGmailConversationReply`, `sendGmailNewConversation`, `assertGmailReplyBody`); keep DI so the vault-backed send fn is injected. |
| 12 | `.../app/[locale]/(dashboard)/sales/email/oauth/[provider]/authorize/route.ts` | Next.js authorize route: session -> mint state -> set cookie -> redirect. | Rebuild as a generic Fastify `authorize` handler. |
| 13 | `.../app/[locale]/(dashboard)/sales/email/oauth/[provider]/callback/route.ts` | Next.js 365-line callback: verify state -> exchange -> vault write -> upsert connection/account -> Gmail watch. | Rebuild as ONE generic Fastify handler; **drop label-as-key fragility**, **drop** the Gmail Pub/Sub watch (deferred). |
| - | `crew-workforce/packages/database/prisma/schema.prisma` (lines 407-426, 566-572, 2188-2244) | `ProviderConnection`, `ProviderAccount`, `ExternalProvider`, `ProviderAccountKind`, `ContentIntegrationStatus`. | Reference for the schema reconciliation; adapt, do not copy the multi-channel sprawl. |

## Target files in connectai

Worktree root: `/home/thor/repos/cobrain-os/.worktrees/foundation-lift`.

| Target | Contents |
|---|---|
| `packages/database/prisma/schema.prisma` | Add `enum ExternalProvider { GMAIL GOOGLE_CALENDAR }`, `enum ProviderAccountKind { GMAIL_MAILBOX GOOGLE_CALENDAR }`; add `model ProviderConnection`, `model ProviderAccount`. Reuse existing `enum ConnectionStatus`. Wire `Workspace` back-relations. (Reconcile with existing `Connection`/`ConnectionSession`, see Adaptation.) |
| `packages/database` migration | One Prisma migration adding the two models + two enums. |
| `packages/connections/package.json` | New workspace package `@connectai/connections`; deps: `zod`, `@connectai/database`, `@connectai/vault` (peer or direct for the route-side send fn). |
| `packages/connections/src/oauth/state.ts` | HMAC state codec (Fastify cookie options, `OAUTH_STATE_SECRET`). |
| `packages/connections/src/oauth/safe-return-to.ts` | Open-redirect guard. |
| `packages/connections/src/oauth/platforms.ts` | `OAUTH_CONFIG`: `gmail` + `google-calendar` entries (Google client). |
| `packages/connections/src/oauth/token-exchange.ts` | `exchangeGoogleCode` (+ `extractEmailFromIdToken`). |
| `packages/connections/src/oauth/refresh.ts` | `refreshGoogleAccessToken`. |
| `packages/connections/src/oauth/transport.ts` | `buildRfc822Message`, `sendGmailMessage`. |
| `packages/connections/src/oauth/index.ts` | Barrel. |
| `packages/connections/src/gmail/scopes.ts` | Gmail scope helpers. |
| `packages/connections/src/gmail/search.ts` | Pure Gmail search mechanics. |
| `packages/connections/src/gmail/thread.ts` | Pure Gmail thread/mark-read mechanics. |
| `packages/connections/src/gmail/send.ts` | Reply / new-conversation orchestration. |
| `packages/connections/src/gmail/types.ts` | Local `LiveConversationSummary` / `LiveConversationThread` / `LiveConversationMessage` types (reshaped from predecessor's `../types`). |
| `packages/connections/src/result.ts` (or import from a shared pkg) | `ok` / `err` / `AppResult<T>` (predecessor's `@/lib/api`). If F1 already exposes an `AppResult`, import it; otherwise add a minimal local copy. |
| `packages/connections/test/*` | Unit tests for `state`, `safe-return-to`, `token-exchange` (mock fetcher), `transport` (header-injection), `search`/`thread` parse. |
| `apps/api/src/routes/oauth/[provider]/authorize.ts` | Generic Fastify authorize handler. |
| `apps/api/src/routes/oauth/[provider]/callback.ts` | Generic Fastify callback handler. |
| `apps/api/src/routes/oauth/index.ts` (or plugin) | Register both routes under `/oauth/:provider/{authorize,callback}`; register `@fastify/cookie`. |

## Implementation steps

### 1. Schema reconciliation (`packages/database`)

The brain schema already has `Connection` / `ConnectionSession` (ERD 4.4 / 4.5: a per-workspace binding to a `ConnectorType` + a vault-keyed session). These model the **brain-side connector registry** (mechanism API/BROWSER, sync cursor, coverage window) and are the durable anchor the ingest loop joins on (`Episode.connectionId`, `ProposedAction.connectionId`). Do NOT delete or duplicate them.

`ProviderConnection` / `ProviderAccount` model the **OAuth-side identity** (which Google account, which mailbox, the credential reference). Reconcile by **adding the OAuth pair alongside** the brain pair and linking them, rather than collapsing:

- Add `ProviderConnection` with `@@unique([workspaceId, provider])`, `status ConnectionStatus @default(NOT_CONNECTED)`, `credentialId` (unique, FK to F2 `Credential`, `onDelete: SetNull`), `accountLabel`, `accountUrl`, `metadata Json?`, timestamps.
- Add `ProviderAccount` with `@@unique([connectionId, kind, externalAccountId])` (the proper key, NOT a label), `externalAccountId` (the mailbox address from the id_token), `displayName` (the human label, separate column), `credentialId`, `status`, `lastError`, `metadata Json?`, timestamps, `@@unique([id, workspaceId])` (composite for tenant-safe FK joins).
- Add an optional `connectionId String?` link on `ProviderConnection` -> `Connection` (or document that the ingest loop resolves the brain `Connection` from the `ProviderConnection` by `(workspaceId, provider)`), so the brain side and OAuth side join cleanly. Pick ONE direction and document it in the migration comment. Simplest for F4: `ProviderConnection` is standalone; the brain `Connection.config` JSON or a later stage carries the `providerConnectionId`. Flag the chosen direction for review.
- Reuse `enum ConnectionStatus` (already `NOT_CONNECTED`/`PENDING`/`READY`/`ACTION_REQUIRED`). predecessor's `ContentIntegrationStatus` adds `BANNED`: drop it.
- Add `enum ExternalProvider { GMAIL GOOGLE_CALENDAR }` and `enum ProviderAccountKind { GMAIL_MAILBOX GOOGLE_CALENDAR }`. (Outlook/Meta/LinkedIn/Twilio/Threads from predecessor: dropped.)
- Add `Workspace` back-relations: `providerConnections ProviderConnection[]`, `providerAccounts ProviderAccount[]`.
- Generate the migration. Keep it additive (no destructive change to `Connection`/`ConnectionSession`).

### 2. `@connectai/connections` scaffold

- Create the package (`package.json`, `tsconfig.json` extending the repo base, `src/`, `test/`). Wire it into the Turborepo workspace + `pnpm`/`npm` workspaces. Add to `apps/api` deps.
- Establish the `AppResult<T>` boundary: if F1/a shared package already exports `ok`/`err`/`AppResult`, import it; otherwise add `src/result.ts` (lift predecessor's shape from `@/lib/api`).

### 3. OAuth lib (`src/oauth/`)

- `state.ts`: lift `state.ts`. Replace `import type { ResponseCookie } from 'next/...'` with the `@fastify/cookie` `CookieSerializeOptions`. Rename the cookie to `oauth_state`. Change `getSigningSecret()` to read `OAUTH_STATE_SECRET` (NOT `INTERNAL_API_SECRET`), throwing if unset. Keep TTL (10m), nonce, `timingSafeEqual`, the clock-skew far-future reject, and the `path: '/'` invariant (note: the next-intl locale-prefix rationale is Next-specific; on Fastify keep `path: '/'` anyway so the cookie survives the Google round-trip). Keep `provider` in the payload.
- `safe-return-to.ts`: lift verbatim; set `DEFAULT` to the ConnectAI post-connect landing path.
- `platforms.ts`: lift the registry shape. Keep `gmail`. Add `google-calendar` sharing `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET`, `access_type=offline` + `prompt=consent` + `include_granted_scopes=true`, Calendar scopes (`https://www.googleapis.com/auth/calendar.readonly` at minimum; `calendar.events` if event writes are in scope). Drop the `outlook` entry and the `CredentialType` import. Provider key type becomes `'gmail' | 'google-calendar'`.
- `token-exchange.ts`: lift `exchangeGmailCode` (rename to `exchangeGoogleCode`, parameterized by provider config) + `extractEmailFromIdToken`. Keep the id_token email-claim resolution (no profile round-trip). Keep the loud `OAUTH_REFRESH_TOKEN_MISSING` / `GMAIL_ID_TOKEN_MISSING` errors. Keep the injectable `fetcher` for tests. Drop the Microsoft path.
- `refresh.ts`: lift `refreshGmailAccessToken` (rename `refreshGoogleAccessToken`). Google does not rotate refresh tokens, so no rotated-token write-back. Drop the Microsoft path.
- `transport.ts`: lift `buildRfc822Message` (+ `stripCrLf`, `encodeHeader`) and `sendGmailMessage` (refresh -> build -> POST -> single 401 refresh-retry -> typed errors). Keep `stripCrLf` BEFORE `encodeHeader` (header-injection invariant). Keep the boundary token; rename `=_predecessor_` -> `=_cobrain_`. Drop the Microsoft transport and the `normalizeEmailAddress` import if not lifted (inline a minimal email validity check or lift that helper too).
- `index.ts`: barrel the Google-only surface. `sendGmailMessage` may be exported here (ConnectAI has no equivalent of predecessor's dispatch-lockdown eslint rule yet); note that all sends should still funnel through one call site for the future action ledger.

### 4. Gmail mechanics (`src/gmail/`)

- `types.ts`: define local `LiveConversationSummary`, `LiveConversationThread`, `LiveConversationMessage` (the fields predecessor's `../types` supplied: `channel`, `providerAccountId`, `externalConversationId`, `lastMessageAt`, `unread`, transient title/participants, message `direction`/`sentAt`/`transientBody`). These transient fields are NOT durably stored (database rules § 2): they are read-live and synthesized.
- `scopes.ts`: lift verbatim.
- `search.ts`: lift the pure functions (`buildGmailConversationSearchQuery`, `parseGmailConversationSummary`, header/date helpers) and the DI-shaped `searchGmailConversationsForChannel` (keep `GmailSearchTransport` + `GmailSearchRepository` ports). Reshape the repository port to ConnectAI's `(workspaceId, providerAccountId)` access.
- `thread.ts`: lift `parseGmailThread`/`parseGmailMessage`/`extractBodyFromPayload` + `fetchGmailConversation`/`markGmailThreadRead` (DI ports).
- `send.ts`: lift `sendGmailConversationReply`/`sendGmailNewConversation`/`assertGmailReplyBody`. The injected `send` fn is the vault-backed one composed in the route/service layer (resolve refresh token from `readSecret(cred_<id>)`, call `sendGmailMessage`).

### 5. Fastify routes (`apps/api`)

Register `@fastify/cookie`. Add a plugin mounting `/oauth/:provider/authorize` and `/oauth/:provider/callback`.

**`authorize.ts`** (GET):
1. Read `{ workspaceId }` from `request.auth` (F1). If unauthed, 401 / redirect to sign-in.
2. Resolve `getOAuthConfig(provider)`; 400/redirect if unknown.
3. Resolve env (`getOAuthEnv`); if `clientId` missing, redirect with `missing_config`.
4. `returnTo = safeReturnTo(query.returnTo)`.
5. Mint payload `{ workspaceId, returnTo, provider, ts, nonce }` (drop predecessor's `workerId`; ConnectAI has no worker entity. Optionally keep a generic `linkTargetId` if a future stage needs it, else omit). Sign with `OAUTH_STATE_SECRET`.
6. Build the Google auth URL (`response_type=code`, `client_id`, `redirect_uri = <publicBase>/oauth/<provider>/callback`, `scope`, `state`, plus `config.authorizationParams`).
7. Set the `oauth_state` cookie (httpOnly, secure in prod, sameSite lax, path `/`, maxAge 10m) and 302 to Google. Use a `publicBase(request)` helper (derive from `x-forwarded-proto`/`host` or a configured `PUBLIC_BASE_URL`) so the `redirect_uri` and cookie are correct behind a proxy.

**`callback.ts`** (GET): ONE handler replacing the 365-line Next version.
1. Read `{ workspaceId }` from `request.auth`. On failure redirect `error&reason=auth`.
2. `config = getOAuthConfig(provider)`; unsupported -> redirect.
3. Read `code`, `queryState` from query; `cookieState` from the `oauth_state` cookie. `decoded = verifyOAuthState(cookieState)`.
4. Reject unless ALL hold: `code` present, `decoded` valid, `queryState` present, `queryState === cookieState` (byte equality), `decoded.provider === provider`, `decoded.workspaceId === workspaceId`. On reject: clear cookie, redirect `safeReturnTo(decoded?.returnTo)` with `state_mismatch`.
5. `exchangeGoogleCode({ provider, code, redirectUri, fetcher })`. On error: clear cookie, redirect `error&reason=<code>`. Log the error code/message (never the token).
6. Upsert the F2 `Credential` (by a stable key; see "drop label-as-key" below) to get `credentialId`.
7. `writeSecret(cred_<credentialId>, JSON.stringify({ provider, refreshToken, emailAddress, scopes }))`. **No access token.** On failure: log loudly, clear cookie, redirect `error&reason=vault_write_failed`.
8. Upsert `ProviderConnection` on `(workspaceId, provider)` -> `status READY`, `accountLabel`, `credentialId`, `metadata { source: 'oauth' }`.
9. Upsert `ProviderAccount` on `(connectionId, kind, externalAccountId)` -> `status READY`, `externalAccountId = emailAddress`, `displayName = "Gmail - " + emailAddress`, `credentialId`, `metadata { source, scopes }`, `lastError: null`.
10. Clear cookie, redirect `safeReturnTo(decoded.returnTo)` with `success`.
11. **Do NOT** call the Gmail Pub/Sub watch (deferred). Connection is `READY` without realtime watch; ingest polls until watch lands in a later stage.

All Prisma writes go through the F1 workspace-scoped client so a cross-tenant `workspaceId` cannot be written.

### 6. Tests

- `state.test.ts`: round-trip sign/verify; tamper -> null; expired `ts` -> null; far-future `ts` -> null; wrong secret -> null.
- `safe-return-to.test.ts`: the four documented vectors (external, `//`, backslash, control-char) all -> DEFAULT; valid same-origin path passes.
- `token-exchange.test.ts`: mock `fetcher`; happy path returns `{ refreshToken, emailAddress, scopes }` from a synthetic id_token; missing `refresh_token` -> `OAUTH_REFRESH_TOKEN_MISSING`; missing/malformed id_token -> typed error.
- `transport.test.ts`: header-injection (`\r\nBcc:`) stripped; RFC 2047 encode for non-ASCII subject; multipart/alt shape.
- `search.test.ts` / `thread.test.ts`: parse synthetic Gmail API payloads into the local conversation types.

## Adaptation / coupling to sever

- **`state.ts`: cookie type + secret.** Replace the Next `ResponseCookie` type with `@fastify/cookie`'s `CookieSerializeOptions`. Sign with a dedicated `OAUTH_STATE_SECRET` (decouple from `INTERNAL_API_SECRET`; the OAuth state signing key should rotate independently of any internal-API auth secret). Keep `path: '/'`, TTL, nonce, constant-time compare, clock-skew reject.
- **`platforms.ts`: drop Outlook, add Calendar.** Remove the `outlook` entry, the `CredentialType` import, and Microsoft env names. Add a `google-calendar` entry pointing at the SAME Google OAuth client (`GOOGLE_OAUTH_CLIENT_ID`/`SECRET`) with Calendar scopes, so a single Google consent covers Gmail + Calendar.
- **Callback: rebuild generic, drop label-as-key.** predecessor deliberately used one `label` string as BOTH the upsert lookup key AND the display value (a documented fragility that breaks reconnect and couples to `extractEmailFromLabel`). ConnectAI uses proper columns: `externalAccountId` (the mailbox, stable lookup key) and `displayName` (human label). The `Credential` upsert keys off a stable composite (`workspaceId` + `provider` + `externalAccountId`), NOT a visible label. This removes the entire `extractEmailFromLabel` / `stableLabel` vs `visibleLabel` coupling.
- **token-exchange: id_token, not profile.** Keep the OIDC `id_token` `email`-claim resolution. The `openid email` scopes make Google return an id_token; no Gmail-profile HTTP round-trip. (The token came from Google over HTTPS authenticated with our client_secret, so the payload is trusted without signature verification per Google's guide.)
- **D4: refresh token only.** Persist only `{ refreshToken, emailAddress, scopes, provider }` in the vault. Do NOT store the access token (short-lived; re-minted per call). No raw mailbox bodies durably stored (database rules § 2).
- **Drop `workerId`.** predecessor threaded a `workerId` through state + linked it to a `Worker`. ConnectAI has no worker entity; drop it from the state payload and callback. The connection attaches at the workspace level.
- **Drop the Microsoft transport, refresh, exchange** entirely (Outlook out of scope).
- **Drop the Gmail Pub/Sub watch** in the callback (deferred; see Risks). Connection reaches `READY` without it.
- **Reshape DI ports** in `gmail/{search,thread}.ts` from predecessor's `communicationChannelId` / `LiveConversation*` types (from `../types`) to local ConnectAI types in `src/gmail/types.ts`. Keep the dependency-injected transport/repository shape: it is what makes these pure and unit-testable.
- **`publicBase`.** predecessor's `publicBase(req)` guarded against Railway's internal bind leaking into the `Location` header. Re-implement a Fastify equivalent (configured `PUBLIC_BASE_URL` or `x-forwarded-*`) so `redirect_uri` matches the value registered in the Google console.

## Acceptance criteria

1. **Live round-trip.** A real Google account completes the OAuth round-trip: `GET /oauth/gmail/authorize` -> Google consent -> `GET /oauth/gmail/callback` returns to the `returnTo` path with `oauth=success`, and a `ProviderConnection(status=READY)` + `ProviderAccount(externalAccountId=<mailbox>, status=READY)` exist for the workspace.
2. **Credential round-trips the vault.** After the callback, `readSecret(cred_<credentialId>)` returns the JSON with `refreshToken` + `emailAddress` + `scopes`, and NO access token. The DB row holds only `credentialId` + metadata, no plaintext secret.
3. **Live Gmail search + send.** Using the stored refresh token: a Gmail search (`searchGmailConversationsForChannel` via the live transport) returns threads for the connected mailbox, AND `sendGmailMessage` delivers a message to a real recipient and returns `{ messageId, threadId }`.
4. **State security holds.** A tampered/expired/replayed state, a `queryState !== cookieState`, a mismatched `provider`, or a cross-workspace `workspaceId` each reject with `state_mismatch` and write nothing.
5. **Migration clean.** `prisma migrate` applies additively, `prisma generate` succeeds, `Connection`/`ConnectionSession` are untouched, typecheck + lint + build pass for `packages/database`, `packages/connections`, and `apps/api`.

(Live criteria 1/3 require `GOOGLE_OAUTH_CLIENT_ID`/`SECRET` + a test Google account; if absent, validate up to the Google redirect and exercise the rest with mock fetchers, see the brief.)

## Review focus

- **State signing / CSRF.** `OAUTH_STATE_SECRET` distinct from `INTERNAL_API_SECRET` and required (throws if unset). HMAC verified with `timingSafeEqual`. Cookie + query state byte-equality enforced. TTL + clock-skew reject intact. Cookie `httpOnly` + `secure` (prod) + `sameSite=lax` + `path=/`.
- **Open redirect.** Every browser-facing redirect (success AND every error path) routes `returnTo` through `safeReturnTo`. The four vectors covered by a test each.
- **Secrets.** Only the refresh token + metadata reach the vault; access token never persisted; no token ever logged (log error codes/messages only); DB rows never hold plaintext (database rules § 5).
- **Tenancy.** `workspaceId` from `request.auth` only, cross-checked against the state payload; all writes through the F1 scoped client; no `workspaceId` read from input.
- **Correctness.** Reconnect works (stable `externalAccountId` key, not label); `refresh_token`-missing fails loud; 401 refresh-retry in send; RFC 822 header-injection stripped; vault-write-failure compensation (loud log + error redirect, no half-written `READY`).
- **TS.** No `any` leaks across the lib boundary; `AppResult` discriminated union; zod at every external-response boundary; the lib stays framework-free (no Fastify/Next imports inside `packages/connections`).

## Risks / open questions

- **Google restricted-scope verification + CASA (external, weeks).** `gmail.modify`, `gmail.send`, and the Calendar scopes are restricted. Production use by external users requires Google OAuth app verification plus a CASA (Cloud Application Security Assessment), which has multi-week external lead time. **Flag: start this in parallel NOW, when F4 begins.** The code lifts and works against a test account / internal-user OAuth client immediately; only the public-production gate depends on verification. Until verified, the OAuth client stays in "Testing" with the owner's account as an allowed test user.
- **Pub/Sub watch deferred.** The predecessor callback registered a Gmail `users.watch` (realtime inbox push). F4 drops it; the connection is `READY` and ingest polls. Realtime watch (Pub/Sub topic + `GmailWatchState` model + `ensureWatch`) is a later stage. Flag the `ACTION_REQUIRED` path predecessor used on watch-failure as not applicable yet.
- **Calendar scope minimization.** Decide `calendar.readonly` vs `calendar.events` based on whether F-stage Calendar writes are in scope. Restricted-scope review cost scales with breadth; request the minimum.
- **Brain `Connection` vs OAuth `ProviderConnection` join.** The reconciliation adds the OAuth pair alongside the brain pair. The exact join direction (does `Connection` reference `ProviderConnection`, or vice versa, or resolve by `(workspaceId, provider)`?) is flagged for review in the migration. Pick the simplest that lets the ingest loop resolve a mailbox's credential from a brain `Connection`.
- **`AppResult` ownership.** If F1 does not expose a shared `ok`/`err`/`AppResult`, F4 adds a local copy in `packages/connections`; consolidate later to avoid drift.
- **`publicBase` correctness behind proxy.** The `redirect_uri` MUST byte-match the Google console entry. Misconfigured `PUBLIC_BASE_URL` / forwarded headers is the most likely live-test failure.

## Implementer subagent brief

> Ready to paste. Worktree root: `/home/thor/repos/cobrain-os/.worktrees/foundation-lift`.

You are implementing foundation-lift stage F4 (connection model + OAuth state + Gmail OAuth) for ConnectAI. Read this spec end to end first: `planning/specs/foundation-lift/F4-connection-model-oauth.md`. Depends on F2 (`packages/vault`, `Credential` model) and F1 (auth + tenancy scoping, `request.auth`, the workspace-scoped Prisma client). Do NOT run git. Do NOT modify the `crew-workforce` reference repo (read-only). No em dashes in prose/comments (use commas/colons/periods/parentheses).

Build, in order:

1. **Schema.** In `packages/database/prisma/schema.prisma`: add `enum ExternalProvider { GMAIL GOOGLE_CALENDAR }`, `enum ProviderAccountKind { GMAIL_MAILBOX GOOGLE_CALENDAR }`, `model ProviderConnection` (`@@unique([workspaceId, provider])`, `credentialId` unique FK -> `Credential` `onDelete: SetNull`, reuse existing `ConnectionStatus`), `model ProviderAccount` (`@@unique([connectionId, kind, externalAccountId])`, `@@unique([id, workspaceId])`, `externalAccountId`, `displayName`, `credentialId`, `status`, `lastError`, `metadata`). Add `Workspace` back-relations. Leave `Connection`/`ConnectionSession` untouched (reconcile, do not duplicate, see spec § Adaptation). Generate one additive migration. Reference predecessor schema lines 407-426, 566-572, 2188-2244.

2. **`@connectai/connections` package.** New workspace pkg. Lift from predecessor (paths in the spec's "Source files to lift" table):
   - `src/oauth/{state,safe-return-to,platforms,token-exchange,refresh,transport,index}.ts`. Swap the Next `ResponseCookie` type for `@fastify/cookie`'s `CookieSerializeOptions`; sign state with `OAUTH_STATE_SECRET`; drop Outlook everywhere; add a `google-calendar` platform entry on the same Google client; keep the id_token email resolution; persist refresh token only.
   - `src/gmail/{scopes,search,thread,send,types}.ts`. Lift the pure mechanics near-verbatim; reshape the predecessor `../types` imports to local `src/gmail/types.ts`; keep the DI transport/repository ports.
   - Keep the `AppResult` / `ok` / `err` boundary (import from F1's shared module if it exists, else add `src/result.ts`). The lib must stay framework-free (no Fastify/Next imports).

3. **Routes (`apps/api`).** Register `@fastify/cookie`. Add `src/routes/oauth/[provider]/{authorize,callback}.ts` + a plugin mounting `/oauth/:provider/{authorize,callback}`. Rebuild predecessor's 365-line Next callback as ONE generic Fastify handler following spec § Implementation step 5: verify state (cookie+query byte-equality, provider + workspace match) -> `exchangeGoogleCode` -> upsert `Credential` (stable key, NOT label) -> `writeSecret(cred_<id>)` refresh-token-only -> upsert `ProviderConnection(READY)` + `ProviderAccount(READY)` -> redirect `safeReturnTo` with status. Drop `workerId`, drop label-as-key, drop the Gmail Pub/Sub watch. Read `workspaceId` from `request.auth` only; write through the F1 scoped client.

4. **Tests** (spec § step 6): `state`, `safe-return-to` (all four vectors), `token-exchange` (mock fetcher), `transport` (header injection + RFC 2047 + multipart), `search`/`thread` parse.

5. **Validate.** `prisma generate` + migrate; typecheck + lint + build for `packages/database`, `packages/connections`, `apps/api`. Run the unit suite.

**Live OAuth note.** Criteria 1 and 3 need `GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_OAUTH_CLIENT_SECRET` (an OAuth client in Testing with the owner's account as a test user) and a real Google account. If those are NOT available in this environment: validate the flow up to the Google redirect (assert the authorize route mints state, sets the `oauth_state` cookie, and 302s to the correct Google URL with the right `scope`/`redirect_uri`/`state`), and unit-test `state` + `token-exchange` + `transport` with a mock `fetcher` injected. Report which criteria were validated live vs mocked. Do NOT run git.
