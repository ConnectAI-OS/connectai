# F5: connectors-core + Gmail/Calendar Connectors

## Objective

Define the single `Connector` contract that the loop calls regardless of mechanism, and ship two `ApiConnector` implementations (Gmail, Google Calendar) against the F4 OAuth + vault scaffolding.

Concretely:

- Create `packages/connectors-core` (`@connectai/connectors-core`): the `Connector` interface (`capabilities()` / `read()` / `act()` / `healthCheck()`), the supporting types (`CapabilityDescriptor`, `LakeRecord`, `ActionOutcome`, `ConnectionStatus`), and a real runtime registry mapping `connector-id -> Connector instance` (register / get / list). This is the unifying contract from pivot doc §2.4. predecessor has no equivalent; its `CommunicationProviderAdapter` is messaging-shaped (conversations / messages / replies), and its `registry.ts` is only a static capability map. So connectors-core is build-with-pattern, not a lift.
- In `packages/connections` (the F4 home of Gmail OAuth + pure mechanics), reshape the predecessor Gmail `adapter.ts` into a `GmailConnector` that satisfies `Connector`: `read()` = search + thread with raw bodies stripped (D4); `act()` = send; `healthCheck()` = token-refresh probe that returns `ACTION_REQUIRED` on failure; `capabilities()` = static descriptor derived from the granted scopes. Add a `CalendarConnector` (list events / create event) on the same shape.
- Keep the predecessor DI shape (repository + transport injected) for testability; `server-adapters.ts` is the reference pattern for assembling a live connector against vault + db + fetch.

The loop never learns which mechanism backs a connection: it resolves a `Connector` by id from the registry and calls the four methods.

## Depends on

(F4 connections+oauth, F2 vault; D4)

- **F4** (`F4-connection-model-oauth.md`): provides `packages/connections` with Gmail OAuth (token-exchange / refresh / transport), the pure Gmail mechanics (`search.ts` / `thread.ts` / `send.ts` / `scopes.ts`), the `ProviderConnection` / `ProviderAccount` / `ConnectionStatus` db model, and the generic authorize + callback routes. F5 consumes the refresh + mechanics; it does not re-lift OAuth.
- **F2** (`F2-vault-credentials.md`): the Infisical-backed vault under the `cred_<id>` convention. Connectors read the refresh token / credential through the vault, never from the db (binding privacy rule §5). The live-assembly path (`server-adapters.ts` analogue) reads `cred_<credentialId>` and refreshes.
- **D4** (privacy posture, `.claude/rules/database.md`, EXECUTION_PLAN.md §Decisions): derived-durable / raw-ephemeral. `read()` returns derived records + breadcrumb only; raw provider bodies pass through transiently and are dropped after synthesis, never returned durably.

## Source files to lift

(table)

All predecessor paths are read-only reference under `/home/thor/repos/crew-workforce/agent-configuration-service/`. Never modify the reference repo.

| Source (predecessor) | Symbols / role | F5 disposition |
|---|---|---|
| `src/lib/communication/providers/types.ts` | `CommunicationProviderAdapter`, `LiveConversation*` types, `COMMUNICATION_PROVIDER_CAPABILITIES` | Reference for shape only. Do **not** lift the messaging types. Map to the generic `Connector` + `LakeRecord` / `ActionOutcome` / `CapabilityDescriptor`. |
| `src/lib/communication/providers/gmail/adapter.ts` | `GmailCommunicationProviderAdapter` (DI: `repository` + `*Transport` + `send`), `notIntegrated` guard | Reshape into `GmailConnector`. Keep the DI constructor + not-integrated guard pattern. `list/fetch` -> `read()`; `sendReply` / `sendNewConversation` -> `act()`. Drop `markRead` / `ensureWatch` from the core contract (Gmail-watch is webhook/F-later, not part of `Connector`). |
| `src/lib/communication/providers/gmail/search.ts` | `searchGmailConversationsForChannel`, `buildGmailConversationSearchQuery`, `parseGmailConversationSummary`, `GmailSearchTransport` / `GmailSearchRepository` | Lift the search + thread-metadata mechanics behind `read()`. Strip `transientTitle` / `transientParticipantLabels` from durable output: keep only what's needed to synthesize + the breadcrumb. |
| `src/lib/communication/providers/gmail/thread.ts` | `fetchGmailConversation`, `parseGmailThread`, `extractBodyFromPayload`, `GmailThreadTransport` / `GmailThreadRepository` | Lift body-extraction mechanics. `extractBodyFromPayload` output is the **raw body**: feed it to synthesis transiently, then drop it. `read()` returns derived content + breadcrumb, never `transientBody`. |
| `src/lib/communication/providers/gmail/send.ts` | `sendGmailConversationReply`, `sendGmailNewConversation`, `assertGmailReplyBody`, `Gmail*Repository`, `SendGmailMessageFn` | Lift behind `act()`. Keep the injected `send` transport + body-validation guards. |
| `src/lib/communication/providers/gmail/scopes.ts` | `GMAIL_OMNICHANNEL_SCOPES`, `hasRequiredGmailOmnichannelScopes`, `normalizeOAuthScopes` | Lift (likely landed in F4). Drive `capabilities()` and `healthCheck()`'s "scopes sufficient?" check from this. |
| `src/lib/communication/providers/gmail/index.ts` | barrel re-export | Pattern only; rebuild the connections barrel to export `GmailConnector` / `CalendarConnector`. |
| `src/lib/communication/providers/registry.ts` | `getCommunicationProviderCapability`, static `COMMUNICATION_PROVIDER_CAPABILITIES` | Anti-pattern reference: predecessor's "registry" is a static capability map, **not** an instance registry. Build a real one in connectors-core. |
| `src/lib/communication/providers/server-adapters.ts` (650+ LOC) | `getServerCommunicationProviderAdapter`, `getGmailAccessToken`, `readEmailSecret`, `resolveProviderAccount`, `gmail*Transport`, `sendGmailViaDispatch`, `refreshGmailAccessToken` use | Reference for live assembly: vault read (`cred_<id>`) -> refresh -> account resolve (status `READY`) -> wire transports -> `send`. Reuse this pattern in the connectai live-connector factory. |
| `src/lib/api/result.ts` | `AppResult<T>`, `ok`, `err`, `AppError` | Do **not** lift. connectai already has the equivalent at `apps/api/src/application/result.ts`. Align (see Target files: connectors-core re-exports / depends on a shared result type). |

## Target files in connectai

(table)

Paths under `/home/thor/repos/cobrain-os/.worktrees/foundation-lift/`.

| Target path | Contents |
|---|---|
| `packages/connectors-core/package.json` | `@connectai/connectors-core`, `"type": "module"`, `main` / `types` -> `src/index.ts`, `exports`, `typecheck` script. Mirror `packages/database/package.json` conventions. |
| `packages/connectors-core/tsconfig.json` | Extend the repo base tsconfig (mirror `packages/database/tsconfig.json`). |
| `packages/connectors-core/src/result.ts` | `AppResult<T>` / `ok` / `err` / `AppError`. Either re-export from a shared location or define the same shape verbatim as `apps/api/src/application/result.ts` so api + connectors agree. Prefer one canonical definition; do not fork the type. |
| `packages/connectors-core/src/types.ts` | `Connector` interface; `CapabilityDescriptor`; `LakeRecord`; `ActionOutcome`; `ConnectionStatus`; query / action input types. See Implementation steps for shapes. |
| `packages/connectors-core/src/registry.ts` | `ConnectorRegistry`: `register(id, connector)`, `get(id): Connector \| undefined`, `list(): { id; connector }[]`. Maps `connector-id -> instance`. Plus a default singleton or factory. |
| `packages/connectors-core/src/index.ts` | Barrel: `export * from './types'`, `'./registry'`, `'./result'`. |
| `packages/connections/src/connectors/gmail-connector.ts` | `GmailConnector implements Connector`, DI constructor `{ repository, searchTransport, threadTransport, send }`. `read()`, `act()`, `healthCheck()`, `capabilities()`. |
| `packages/connections/src/connectors/calendar-connector.ts` | `CalendarConnector implements Connector`. `read()` = list events; `act()` = create event; `healthCheck()` = refresh probe; `capabilities()` = Calendar scope descriptor. Same DI shape. |
| `packages/connections/src/connectors/calendar/transport.ts` | Google Calendar `events.list` / `events.insert` fetch transport (new; the Calendar analogue of predecessor's `gmail*Transport`). |
| `packages/connections/src/connectors/server-connectors.ts` | Live factory (connectai analogue of `server-adapters.ts`): resolve account -> vault read `cred_<id>` -> refresh -> build transports -> return a wired `Connector`; register Gmail + Calendar into the registry by `connector-id`. |
| `packages/connections/src/index.ts` | Re-export `GmailConnector`, `CalendarConnector`, and the server-connector factory. |
| `packages/connectors-core/__tests__/registry.test.ts` | Registry register / get / list. |
| `packages/connections/src/connectors/__tests__/gmail-connector.test.ts` | DI-mocked transport + repository: `read()` drops raw bodies; `act()` sends; `healthCheck()` flips expired-token -> `ACTION_REQUIRED`. |
| `packages/connections/src/connectors/__tests__/calendar-connector.test.ts` | DI-mocked: `read()` lists events as records; `act()` creates an event. |

## Implementation steps

1. **Define the contract (`connectors-core/src/types.ts`).** Author the generic types from pivot §2.4. Suggested shapes (concretize during impl):

   ```ts
   export type ConnectionStatus =
     | { state: 'HEALTHY' }
     | { state: 'ACTION_REQUIRED'; reason: string }   // re-auth / scope / refresh failure
     | { state: 'ERROR'; reason: string }

   export interface CapabilityDescriptor {
     connectorId: string                 // e.g. 'gmail', 'google-calendar'
     provider: string                    // 'GMAIL' | 'GOOGLE_CALENDAR'
     reads: string[]                     // e.g. ['email.thread']
     actions: string[]                   // e.g. ['email.send'] / ['calendar.event.create']
     scopes: string[]                    // granted/required OAuth scopes
   }

   export interface LakeRecord {
     connectorId: string
     kind: string                        // 'email.thread' | 'calendar.event'
     derived: string                     // SYNTHESIZED text only - never a raw body (D4)
     breadcrumb: { provider: string; externalId: string; permalink?: string }
     occurredAt: Date | null
     participantsHash?: string           // opaque handle; never display names/addresses
   }

   export interface ActionOutcome {
     status: 'SUBMITTED' | 'FAILED'
     externalId?: string                 // e.g. threadId / eventId
     detail?: string
   }

   export interface Connector {
     capabilities(): CapabilityDescriptor
     read(query: ReadQuery): Promise<AppResult<LakeRecord[]>>
     act(action: ConnectorAction): Promise<AppResult<ActionOutcome>>
     healthCheck(): Promise<AppResult<ConnectionStatus>>
   }
   ```

   `ReadQuery` / `ConnectorAction` carry `{ workspaceId, providerAccountId, ... }` plus per-kind params (search filter for Gmail; time-window for Calendar; recipient/subject/body for send; event fields for create). Keep them discriminated by `kind` so one `act()` switch handles both connectors' actions.

2. **Build the registry (`connectors-core/src/registry.ts`).** A `Map<string, Connector>`: `register(id, connector)`, `get(id)`, `list()`. This is the per-workspace connection registry resolution point from §2.4 (the loop calls `read`/`act` against the registry; adding a tool is a registry entry, not a loop code change). Unlike predecessor's static `COMMUNICATION_PROVIDER_CAPABILITIES`, this holds live instances.

3. **Align the result type.** Reuse connectai's `AppResult` shape (`apps/api/src/application/result.ts`). Either export it from a shared spot both packages import, or define it once in `connectors-core/src/result.ts` and have `apps/api` import from there. Do not duplicate-and-diverge; the predecessor `lib/api/result.ts` is byte-identical to connectai's already, so alignment is mechanical.

4. **GmailConnector (`packages/connections/src/connectors/gmail-connector.ts`).** Reshape `adapter.ts`:
   - Constructor keeps DI: `{ repository, searchTransport, threadTransport, send }` plus a not-integrated guard (port `notIntegrated`).
   - `capabilities()`: static `CapabilityDescriptor` built from `GMAIL_OMNICHANNEL_SCOPES` (`scopes.ts`): `reads: ['email.thread']`, `actions: ['email.send']`.
   - `read(query)`: run `searchGmailConversationsForChannel` (or a generalized search) to get thread ids, fetch each thread (`fetchGmailConversation` mechanics) to get message bodies via `extractBodyFromPayload`, **synthesize derived text from the bodies, then drop the bodies**, and emit `LakeRecord[]` with `{ provider: 'GMAIL', externalId: threadId }` breadcrumbs. The raw `transientBody` must never appear in the returned records (D4). (Synthesis itself may be a passed-in synthesize fn or an F6/loop concern; at minimum `read()` must not return raw bodies, and the breadcrumb must let the loop re-fetch live.)
   - `act(action)` for `kind: 'email.send'`: validate body (`assertGmailReplyBody`), then call the injected `send` transport (the `sendGmailViaDispatch` analogue); return `ActionOutcome { status: 'SUBMITTED', externalId: threadId }`.
   - `healthCheck()`: probe `refreshGmailAccessToken` (via repository); on refresh failure (401 / invalid_grant) return `ConnectionStatus { state: 'ACTION_REQUIRED', reason: 're-auth required' }`; optionally check `hasRequiredGmailOmnichannelScopes` and return `ACTION_REQUIRED` if scopes are insufficient; else `HEALTHY`.

5. **CalendarConnector (`packages/connections/src/connectors/calendar-connector.ts`).** Same DI shape, new transport (`calendar/transport.ts`) hitting `https://www.googleapis.com/calendar/v3/calendars/{id}/events`:
   - `capabilities()`: `reads: ['calendar.event']`, `actions: ['calendar.event.create']`, Calendar scopes (`calendar.readonly` + `calendar.events`).
   - `read(query)`: `events.list` over a time window -> map each event to a `LakeRecord { kind: 'calendar.event', derived: <synthesized summary>, breadcrumb: { provider: 'GOOGLE_CALENDAR', externalId: eventId, permalink: htmlLink } }`. Drop raw description/notes bodies and attendee display names/emails per binding rule §2; keep only derived text + a `participantsHash`.
   - `act(action)` for `kind: 'calendar.event.create'`: `events.insert`; return `ActionOutcome { status: 'SUBMITTED', externalId: eventId }`.
   - `healthCheck()`: same refresh probe -> `ACTION_REQUIRED` on failure.

6. **Live factory + registration (`server-connectors.ts`).** Port the `server-adapters.ts` assembly pattern: `resolveProviderAccount` (status must be `READY`), `readSecret('cred_' + credentialId)`, `refreshGmailAccessToken`, build the fetch transports (lift `gmailSearchTransport` / `gmailThreadTransport`; add the Calendar transport), wire the `send` fn, instantiate the connector. Register each as `registry.register('gmail', gmailConnector)` / `registry.register('google-calendar', calendarConnector)` keyed by connector-id so the loop resolves by id.

7. **Barrels + package wiring.** Add `packages/connectors-core` to the workspace (it's already globbed by `packages/*`). Export everything from the two barrels. Ensure `@connectai/connections` depends on `@connectai/connectors-core`.

8. **Tests.** connectors-core: registry behavior. connections: DI-mock the transport + repository so no network is needed: assert `read()` output contains no raw body string, `act()` calls `send` and returns `SUBMITTED`, `healthCheck()` maps a refresh failure to `ACTION_REQUIRED`. If a live Google account is available, add an opt-in integration test that does a real search + send + event-create.

## Adaptation / coupling to sever

- **De-message the contract.** predecessor's adapter is shaped around conversations / messages / replies / mark-read / watch / webhooks. Collapse that to four generic methods. `markRead`, `ensureWatch`, and `handleWebhook` are **not** part of `Connector`; Gmail-watch is a webhook/notification concern handled elsewhere (later stage), not core read/act.
- **Sever the durable raw-body leak (D4, the load-bearing change).** predecessor's `LiveConversationMessage.transientBody` / `LiveConversationSummary.transientTitle` / `transientParticipantLabels` are "live-render-only" and must never persist; connectai goes further: `read()` returns **derived records, not transient fields**. `extractBodyFromPayload` output, subjects, snippets, sender/attendee display names and email addresses, and per-message provider ids are forbidden in durable output (binding rule §2). Only `derived` text + `{ provider, externalId, permalink }` breadcrumb + opaque `participantsHash` survive.
- **Real registry, not a static map.** Build instance register / get / list; do not lift `COMMUNICATION_PROVIDER_CAPABILITIES` as the registry.
- **Keep DI, drop predecessor business coupling.** Retain repository + transport injection (it's what makes this testable without network). Drop the predecessor-domain coupling baked into `server-adapters.ts`: lead/contact resolution, `communicationChannelId`, `emailRecord` / `instagramRecord` lookups, `dispatchEmail`, Meta/Instagram. connectai's `read()` query is workspace + account + filter, not lead-channel-shaped.
- **Result type: align, don't duplicate.** Use the existing connectai `AppResult`; do not import from predecessor.
- **Vault + db boundaries (rule §5).** Credentials come from the vault by `cred_<id>`; db rows hold only the vault key + non-sensitive metadata. Connectors never read plaintext from the db and never log it.

## Acceptance criteria

(read() returns derived Gmail+Calendar records with raw bodies dropped; act() sends an email / creates a calendar event; healthCheck() flips an expired token to ACTION_REQUIRED; registry resolves a connector by id)

- `GmailConnector.read()` returns `LakeRecord[]` with derived text + `{ provider: 'GMAIL', externalId }` breadcrumbs and **no raw body / subject / display-name / email-address** anywhere in the output (assert the raw body string is absent).
- `CalendarConnector.read()` returns `LakeRecord[]` for calendar events with `{ provider: 'GOOGLE_CALENDAR', externalId, permalink }` breadcrumbs and raw description/attendee PII dropped.
- `GmailConnector.act({ kind: 'email.send', ... })` submits an email (live: real send; mock: `send` transport invoked) and returns `ActionOutcome { status: 'SUBMITTED', externalId: threadId }`.
- `CalendarConnector.act({ kind: 'calendar.event.create', ... })` creates an event and returns `ActionOutcome { status: 'SUBMITTED', externalId: eventId }`.
- `healthCheck()` on a connector whose refresh token is expired/revoked returns `ConnectionStatus { state: 'ACTION_REQUIRED', ... }` (not `HEALTHY`, not a thrown error).
- The registry resolves a wired connector instance by id: `registry.get('gmail')` and `registry.get('google-calendar')` return the registered instances; `list()` enumerates both.
- `pnpm -w typecheck` (or the repo's typecheck) passes for `@connectai/connectors-core` and `@connectai/connections`; both connectors structurally satisfy `Connector`.

## Review focus

(privacy: no raw bodies durable, correctness, the interface fit, TS)

- **Privacy (D4, binding rule §2, the primary gate):** confirm no code path lets a raw provider body, subject, snippet, display name, email address, or per-message provider id reach the `LakeRecord` returned by `read()` or any durable sink. The body extracted from the Gmail payload must be synthesize-and-discard only. Breadcrumb is `{ provider, externalId, permalink }`; participants are hashed.
- **Interface fit:** both connectors satisfy `Connector` structurally with no method-specific escape hatches leaking into the loop; the loop can call all four methods knowing only the id.
- **Correctness:** error propagation via `AppResult` (no thrown control flow); `healthCheck` maps refresh-failure / insufficient-scope to `ACTION_REQUIRED`, transient/5xx to `ERROR`; `act` returns `FAILED` (not throw) on transport failure.
- **TS:** strict types; discriminated `ReadQuery` / `ConnectorAction`; no `any` in the contract; one canonical `AppResult` (no predecessor import, no forked copy).
- **Vault/db boundary:** secrets only from the vault by `cred_<id>`; nothing sensitive logged.

## Risks / open questions

- **Where does synthesis live?** `read()` must not return raw bodies, but synthesis (raw -> derived) may be an F6 / loop concern. Open: does `GmailConnector.read()` call an injected `synthesize(raw) -> derived` fn, or return a thin "fetched, to-be-synthesized" handle plus the breadcrumb while the raw lives only in the TTL `EpisodeRaw` zone? Default for F5: inject a synthesize fn (or a stub) so the contract is body-free at the boundary; wire the real synthesizer when F6 lands. Either way, raw never crosses the durable boundary.
- **Google restricted-scope verification (blocks production, not F5 code):** `gmail.modify` / `gmail.send` and Calendar scopes are restricted; production needs OAuth app verification + CASA (weeks, external; kicked off in F4). Code lifts and tests now against a test account; verification runs in parallel.
- **Calendar transport is net-new** (predecessor has no Calendar). The event -> `LakeRecord` mapping and the create-event request body are new surface; review against the Google Calendar v3 API and the privacy rule (drop attendee PII).
- **`ReadQuery` generality:** Gmail search is email-address / filter shaped; Calendar is time-window shaped. Keep `ReadQuery` discriminated by `kind` rather than forcing one query shape; confirm the loop only ever passes a `kind` the connector's `capabilities().reads` advertises.
- **`connector-id` taxonomy:** strings (`'gmail'`, `'google-calendar'`) vs an enum vs `provider + accountId` composite for per-workspace multi-account. F5 keys the registry by a stable connector-id; whether the per-workspace binding key is `connectorId` or `connectorId:providerAccountId` should be confirmed against the F4 connection-registry row shape.
- **`act()` idempotency / approval:** F5 only exposes `act()`; the approval gate + idempotency key + ledger are F7. Ensure `act()` is a clean seam F7 can wrap (it should not itself decide whether an action is approved).

## Implementer subagent brief

(ready-to-paste; validation can use a live Google account if available, else DI-mock the transport/repository; no git)

> You are implementing **F5: connectors-core + Gmail/Calendar Connectors** in the cobrain-os foundation-lift worktree (`/home/thor/repos/cobrain-os/.worktrees/foundation-lift`). Read this spec (`planning/specs/foundation-lift/F5-connectors-core.md`) in full first, then read pivot §2.4 (`planning/SELF_IMPROVING_COMPANY_PIVOT.md`) and the binding privacy rule (`.claude/rules/database.md`). The predecessor reference under `/home/thor/repos/crew-workforce/agent-configuration-service/` is **read-only**: read it, never modify it.
>
> Build, in order:
> 1. `packages/connectors-core` (`@connectai/connectors-core`): `src/types.ts` (`Connector`, `CapabilityDescriptor`, `LakeRecord`, `ActionOutcome`, `ConnectionStatus`, `ReadQuery`, `ConnectorAction`), `src/registry.ts` (instance registry: `register` / `get` / `list`), `src/result.ts` (align with `apps/api/src/application/result.ts`; do not fork or import from predecessor), `src/index.ts`, `package.json` + `tsconfig.json` mirroring `packages/database`.
> 2. In `packages/connections`: `GmailConnector` (reshape predecessor `gmail/adapter.ts` + `search.ts` + `thread.ts` + `send.ts` + `scopes.ts`) and `CalendarConnector` (net-new, Google Calendar v3 `events.list` / `events.insert`), both `implements Connector`, both keeping the predecessor DI shape (`{ repository, transports, send }`). Add a `server-connectors.ts` live factory (port the `server-adapters.ts` assembly: resolve account READY -> vault `cred_<id>` -> `refreshGmailAccessToken` -> wire transports) that registers both connectors into the registry by id (`'gmail'`, `'google-calendar'`).
>
> **Privacy is the hard constraint (D4 / binding rule §2):** `read()` returns derived text + `{ provider, externalId, permalink }` breadcrumb + opaque `participantsHash` only. Raw bodies, subjects, snippets, display names, email addresses, and per-message provider ids must never appear in a returned `LakeRecord` or any durable sink. The Gmail body from `extractBodyFromPayload` is synthesize-and-discard. Drop predecessor's `transient*` fields entirely.
>
> Drop from the contract: `markRead`, `ensureWatch`, webhooks, and all predecessor lead/contact/Instagram/`dispatchEmail` coupling. Errors flow through `AppResult` (no thrown control flow); `healthCheck` maps refresh-failure / insufficient-scope to `ACTION_REQUIRED`.
>
> **Validation:** if a live Google account is available, run a real Gmail search + send and a Calendar list + create. Otherwise DI-mock the transport + repository (no network) and assert: `read()` output contains no raw body string; `act()` invokes `send` and returns `SUBMITTED`; `healthCheck()` returns `ACTION_REQUIRED` on a simulated expired/revoked refresh token; the registry resolves both connectors by id. Run the repo typecheck for both packages and confirm it passes.
>
> Stay within `packages/connectors-core`, `packages/connections`, and minimal touch to `apps/api` only if needed to share the result type. **Do not run git** (no add / commit / branch / push). Do not modify the predecessor reference repo. Report what you built, test results, and any open question from the Risks section you had to resolve.
