# Connector Spec: <Display Name>

> Fill every section. If a section is N/A, write `N/A` plus one reason. `/buildConnector` fills this
> from research BEFORE generating code. Conforms to `@connectai/connectors-core` (`Connector` /
> `LakeRecord` / `AppResult`). No em dashes.

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard: it returns a `ReadResult`
(`{ records, nextCursor }`) carrying the derived `LakeRecord[]` (each record is derived text + breadcrumb
+ a single opaque `participantsHash`), never raw bodies. `read()` honors the optional `query.window`
(`{ sinceCursor, after, before, limit }`) and returns the advanced `nextCursor` in the `ReadResult`,
which the orchestrator persists. The dotted read `kind` is mapped to the `EpisodeKind` enum at the
persistence boundary by the ingestion orchestrator, not by the connector.

## 1. Identity
- connectorId: `<lower_snake>`            # CapabilityDescriptor.connectorId
- displayName: `<Display Name>`
- provider (breadcrumb.provider): `<UPPER_LABEL>`
- status: `<PROPOSED | BUILT | SHIPPED>`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `<API | BROWSER>`
- Sanctioned API exists?: `<YES url | NO>`
- DECISION: if a sanctioned API exists, mechanism MUST be API. State why this is compliant. BROWSER is
  permitted ONLY when no usable API exists (never browser-drive an app that has a sanctioned API).

## 3. Auth model
- session kind: `<OAUTH_TOKEN | BROWSER_STORAGE_STATE>`   # ConnectionSessionKind
- auth requirement: `<OAUTH standard | OAUTH non-standard | API_KEY_PASTE | BROWSER_LOGIN>`
- capabilities().scopes value: `<exact OAuth scopes, or ['api_key'] for key-paste>`
- New scopes / new secrets / new vault access beyond standard?: `<YES (-> human gate) | NO>`
- Vault custody: the secret lives in the vault under `cred_<id>`; the DB holds only the vault key. The
  connector receives a resolved session via its DI/live-factory, never the vault key. For BROWSER:
  `storageState` is INJECTED only, never saved back from the browser.
- Token refresh: `<how, or N/A>`

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
> The /buildConnector pipeline and the harness cannot do any of this; it is human work with a provider.
> Merging the connector code does NOT make it functional. List every step a human must complete before a
> first real connection can go live, with owner and lead time. Mark the connector `needs-provisioning`
> until done.
- One-time platform app registration (OAUTH): `<provider developer console URL; register the ConnectAI
  app; obtain client_id + client_secret; configure redirect URI(s); request/justify the exact scopes;
  any app review / verification / marketplace listing required, with lead time; where the PLATFORM
  client credentials are stored (vault, NOT per-user cred_<id>)>` or `N/A` for non-OAuth.
- Per-user onboarding (what the USER does): `<OAuth consent + page/scope grant, OR paste an API key the
  user generates where, OR the one-time browser login + 2FA for session capture>`.
- Preconditions / gating: `<plan tier (e.g. Business-only key creation), admin approval, allowlists,
  partner-program application, billing setup (e.g. Stripe Connect platform), region limits>`.
- Approval / review lead time: `<e.g. instant, Google OAuth verification ~days-weeks, Zoom app review
  ~4 weeks, Slack Marketplace listing, Meta app review>` and who owns the submission.
- Provisioning status: `<NOT_STARTED | SUBMITTED | LIVE>` (a connector cannot serve real workspaces at
  LIVE-readiness until this is LIVE).

## 4. Capabilities
- reads: `[ '<kind>' ]`                    # dotted strings, e.g. 'chat.thread'
- actions: `[ '<kind>' ]`                  # e.g. 'chat.post', or [] for read-only
- per read kind -> EpisodeKind at persistence: `<kind> -> <EMAIL_THREAD|CHAT_THREAD|MEETING_TRANSCRIPT|CALENDAR_EVENT|DOCUMENT|NEW: name>`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: `<what unit>`
- kind: `<dotted kind>`
- externalId RULE: `<deterministic formula, e.g. channelId + ':' + threadTs>`
- occurredAt: `<which provider timestamp = valid-time anchor>`
- participantsHash basis: `<which raw handles feed hashParticipants(); confirm NO names/emails durable>`
- breadcrumb: `{ provider: <>, externalId: <>, permalink: <url template> }`
- derived text: `<what the synthesizer produces from the raw, non-verbatim>`

## 6. Privacy mapping (synthesized vs dropped) -- BINDING
- Derived durably (in `derived`): `<facts/decisions/summary the synthesizer extracts>`
- Dropped after synthesis (raw zone only): `<raw bodies, subjects, names, emails, per-message ids,
  verbatim text>`
- Confirm: the emitted LakeRecord passes the privacy lint (no forbidden fields, no email in derived,
  opaque participantsHash).

## 7. Sync / backfill
- incremental delta: `<how new-only data is fetched>`
- cold-start window: `<recent window for a first answer in minutes>`
- backfill: `<how older history fills behind, throttled under budget>`
- cursor: `<what the orchestrator persists; read() now HONORS query.window (sinceCursor/after/before/
  limit) and returns the advanced nextCursor in the ReadResult, which the orchestrator persists and
  passes back as the next window.sinceCursor; the cursor described above is what gets returned as
  nextCursor>`
- cadence: `<recent poll interval; reconcile interval>`

## 8. Rate limits & pagination
- provider limits: `<quotas>`
- pagination: `<cursor/token, page size>`
- backoff: `<strategy on 429>`

## 9. Health check
- API: `<what call proves liveness; mapping to ConnectionStatus {HEALTHY|ACTION_REQUIRED|ERROR}>`
- BROWSER layout health check: `<selector/structure probe that detects drift -> ACTION_REQUIRED>`

## 10. ToS posture
- tosRisk: `<LOW | MEDIUM | HIGH>`
- ToS notes: `<relevant clauses; confirm never-browser-if-sanctioned-API honored>`

## 11. Error / ACTION_REQUIRED conditions
- `<TOKEN_EXPIRED | SCOPE_REVOKED | RATE_LIMITED | LAYOUT_DRIFT | PROVIDER_ERROR>` -> which maps to
  `{state:'ACTION_REQUIRED'}` vs a transient `{state:'ERROR'}` retry.

## 12. Act semantics (if any actions)
- per action kind: payload shape, idempotency, whether it sends comms (-> redacted ledger sentinel),
  the returned `ActionOutcome.externalId`.

## 13. Test fixtures & golden cases
- recorded fixtures: `<files under fixtures/>`
- golden read cases: `<query (with optional window) -> expected ok({ records: LakeRecord[], nextCursor })>`
- knownForbiddenStrings: `<the raw names/emails/subjects the lint asserts are absent from derived>`
- negative privacy fixture: `<a record that WOULD leak, asserted caught by the lint>`

## 14. Open dependencies
- `<provider gotchas; whether a NEW EpisodeKind enum member + migration is needed; whether a new
  ReadQuery kind must be added to @connectai/connectors-core (a human-gated contract change)>`
