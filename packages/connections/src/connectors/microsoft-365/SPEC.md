# Connector Spec: Microsoft 365

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard and returns derived `LakeRecord` rows only. It honors `query.window` and returns `nextCursor` from the injected Graph client. The dotted read kind is mapped to `EpisodeKind` by ingestion.

## 1. Identity
- connectorId: `microsoft-365`
- displayName: `Microsoft 365`
- provider: `MICROSOFT_365`
- status: `BUILT`

## 2. Mechanism
- mechanism: `API`
- Sanctioned API exists?: `YES`, Microsoft Graph.
- Decision: use Microsoft Graph APIs. Browser automation is forbidden because sanctioned APIs exist.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`, authorization code with refresh token.
- capabilities().scopes value: `openid`, `profile`, `email`, `offline_access`, `User.Read`, `Mail.Read`, `Calendars.Read`, `Files.Read.All`, `Sites.Read.All`, `Chat.Read`, `ChannelMessage.Read.All`.
- New scopes / new secrets / new vault access beyond standard?: `YES`, Microsoft platform OAuth app credentials and per-user refresh tokens.
- Vault custody: refresh tokens live only in the vault under `cred_<id>`. The DB stores only the credential key.
- Token refresh: Microsoft identity platform refresh token flow.

## 3b. Provider provisioning
- One-time platform app registration: create an app registration in Microsoft Entra admin center, configure redirect URI, request Microsoft Graph delegated permissions above, request admin consent where required, and vault platform client credentials.
- Per-user onboarding: user signs in with Microsoft, consents, and any tenant admin grants required permissions.
- ConnectAI authorize entrypoint: `/oauth/microsoft-365/authorize?returnTo=/connections`; ConnectAI generates the Microsoft authorize URL from the platform OAuth config.
- Registered redirect URI: `https://connai.dev/oauth/microsoft-365/callback`.
- Preconditions / gating: tenant admin approval is likely for `Files.Read.All`, `Sites.Read.All`, `Chat.Read`, and `ChannelMessage.Read.All`.
- Approval / review lead time: tenant/admin approval varies by customer.
- Provisioning status: `NOT_STARTED`.

## 4. Capabilities
- reads: `email.thread`, `calendar.event`, `document`, `chat.thread`
- actions: `[]`
- mapping: `email.thread -> EMAIL_THREAD`, `calendar.event -> CALENDAR_EVENT`, `document -> DOCUMENT`, `chat.thread -> CHAT_THREAD`

## 5. Record mapping
- Outlook mail: conversation thread maps to `email.thread`.
- Outlook calendar: event maps to `calendar.event`.
- OneDrive: drive items are enumerated from `/me/drive/root/delta`, so an unbounded read can crawl the user's drive hierarchy rather than only recent files.
- Teams: user chats are listed from `/me/chats`; chat messages are read from `/chats/{chat-id}/messages`.
- externalId: stable Graph object id or composed team/channel/message id.
- occurredAt: provider updated or created timestamp.
- participantsHash basis: transient user ids or addresses, hashed and discarded.
- breadcrumb: provider, externalId, and Graph web URL when available.
- derived text: non-verbatim summary, decision, status, risk, or owner facts.

## 6. Privacy mapping
- Derived durably: synthesized facts, decisions, status, and business implications.
- Dropped after synthesis: raw bodies, subjects, filenames if sensitive, document text, names, emails, message ids, and provider snippets.
- Confirm: harness fixtures assert forbidden raw strings are absent.

## 7. Sync / backfill
- incremental delta: Graph delta APIs where available, or updated-time windows through the injected client. Documents persist the OneDrive root delta link when Graph returns it.
- cold-start window: windowed mail, calendar, document, and Teams activity.
- backfill: older windows throttled by provider quota.
- cursor: Graph delta token or provider-specific watermark returned as `nextCursor`.
- cadence: source-dependent polling by ingestion orchestrator.

## 8. Rate limits & pagination
- provider limits: Microsoft Graph throttling applies per app and tenant.
- pagination: `@odata.nextLink`, delta links, and page tokens.
- backoff: respect 429 and `Retry-After`.

## 9. Health check
- API: lightweight Graph identity or profile probe through the injected client.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: sanctioned APIs and OAuth consent only.

## 11. Error / ACTION_REQUIRED conditions
- Unauthorized, forbidden, missing scopes, revoked refresh token, or missing admin consent maps to `ACTION_REQUIRED`.
- Provider throttling and 5xx map to `ERROR`.

## 12. Act semantics
- `N/A`, read-only MVP.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `microsoft-365-connector.test.ts`.
- golden read cases: Outlook mail, Outlook calendar, OneDrive/SharePoint document, and Teams chat.
- knownForbiddenStrings: raw subjects, bodies, names, and emails.
- negative privacy fixture: email address leak caught by privacy lint.

## 14. Open dependencies
- Live Graph transport and OAuth platform provisioning are required before real workspace activation.
- No new `ReadQuery` kind or `EpisodeKind` migration is needed.
