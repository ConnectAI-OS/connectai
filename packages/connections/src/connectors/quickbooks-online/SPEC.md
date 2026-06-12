# Connector Spec: QuickBooks Online

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. Posture is GOVERNED-RAW (`.claude/rules/database.md` section 2):
`read()` returns a `ReadResult` (`{ records, nextCursor }`) carrying `LakeRecord[]` where each record is
derived text plus breadcrumb plus a single opaque `participantsHash`, and the transaction's
human-readable text is carried durably but ONLY token-windowed onto `rawChunks` (via the shared
`windowRawText`). No raw provider body reaches any NON-`rawChunks` field. `read()` honors the
optional `query.window` (`{ sinceCursor, after, before, limit }`) and returns the advanced
`nextCursor` in the `ReadResult`, which the orchestrator persists. The dotted read `kind` is mapped to
the `EpisodeKind` enum at the persistence boundary by the ingestion orchestrator, not by the connector.

## 1. Identity
- connectorId: `quickbooks-online`
- displayName: `QuickBooks Online`
- provider (breadcrumb.provider): `QUICKBOOKS_ONLINE`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, Intuit documents the QuickBooks Online Accounting API as a REST API
  for forms and transaction entities: https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api
- DECISION: QuickBooks Online has a sanctioned Accounting API and OAuth 2.0 authorization flow, so the
  connector must use API. Browser automation is forbidden by the connector factory rule.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`
- capabilities().scopes value: `['com.intuit.quickbooks.accounting']`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new Intuit platform OAuth
  client credentials and a per-user QuickBooks Online refresh token are required.
- Vault custody: the per-user refresh token and realm id live in the vault under `cred_<id>`; the DB
  holds only the vault key and non-sensitive metadata. The connector receives a resolved access token
  and realm id via its DI/live-factory, never the vault key.
- Token refresh: Intuit OAuth 2.0 refresh-token grant via
  `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer`. The implementation handles refresh
  token rotation by writing a returned replacement refresh token back to the vault. Intuit announced a
  five-year maximum refresh token validity for QuickBooks accounting and payments scopes, with the
  first affected tokens expiring in October 2028:
  https://medium.com/intuitdev/important-changes-to-refresh-token-policy-8443779d40db

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): create an app in the Intuit Developer Portal, enable the
  QuickBooks Online Accounting API scope, obtain the production `client_id` and `client_secret`, set
  redirect URI(s) such as `https://<api-origin>/oauth/quickbooks-online/callback`, set the reconnect
  URL required by Intuit's refresh-token policy, and store platform credentials as `INTUIT_CLIENT_ID`
  and `INTUIT_CLIENT_SECRET` in the platform vault or deployment secret store. Intuit docs:
  https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0
- Per-user onboarding (what the USER does): click Connect, complete Intuit OAuth consent, choose a
  QuickBooks Online company, and authorize the accounting scope. The callback supplies the `realmId`
  used as the stable company account id.
- Preconditions / gating: production app credentials from Intuit are required. App Store listing is
  optional for private OAuth connect, but production access must comply with Intuit platform
  requirements. QuickBooks Payments API is not requested, so this connector does not enter the
  Payments API PCI posture. Intuit platform requirements:
  https://developer.intuit.com/app/developer/qbo/docs/go-live/publish-app/platform-requirements
- Approval / review lead time: `NOT_STARTED`. Owner must complete Intuit production app setup and any
  Intuit review or partner-program step required for the deployment model.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'payment' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `payment -> PAYMENT`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one QuickBooks Online accounting transaction entity, currently
  `Invoice`, `Bill`, `Payment`, `BillPayment`, `Purchase`, `SalesReceipt`, `RefundReceipt`, or
  `CreditMemo`.
- kind: `payment`
- externalId RULE: `<EntityName>:<QuickBooks Id>`, for example `Invoice:9001`.
- occurredAt: provider `TxnDate`, falling back to `MetaData.CreateTime` when no transaction date is
  available.
- participantsHash basis: opaque QuickBooks reference ids only, such as `CustomerRef.value`,
  `VendorRef.value`, or `EntityRef.value`. Names, emails, and addresses are carried durably only via
  `rawChunks` (governed-raw), never on the participant handle / hash.
- breadcrumb: `{ provider: QUICKBOOKS_ONLINE, externalId: <EntityName:Id> }`. No permalink is emitted
  until a documented, stable Intuit deep-link format is approved.
- derived text: deterministic, non-verbatim financial facts: transaction type, status, amount,
  currency, open balance, transaction date, and update timestamp.
- rawChunks: the transaction's human-readable text, token-windowed via `windowRawText`. Assembled from
  `DocNumber`, `PrivateNote`, `CustomerMemo`, customer/vendor/entity/payment-method ref NAMES, billing /
  shipping / vendor address lines, and per-line `Description` + item/account NAMES.

## 6. Privacy mapping (derived vs governed-raw) -- BINDING
- Derived durably (in `derived`): transaction type/status, amount/currency, open balance, transaction
  date, update timestamp, and derived AR/AP/cash state implied by those facts.
- Governed-raw durably (ONLY on `rawChunks`, never on any other field): customer/vendor/entity names,
  billing and shipping addresses, invoice line descriptions, item/service names, account NAMES, memos,
  private notes, customer memos, and the document number (kept for lexical recall of invoice numbers).
- Excluded from `rawChunks` entirely (not human-readable substrate): exact monetary amounts
  (`TotalAmt` / `Amount` / `Balance`), GL / account ledger CODES (ref `value`), and all provider ids.
  Amounts/balances live only on the connector's numeric fields (synthesis input); ids live only on the
  `externalId` / breadcrumb.
- Confirm: the emitted LakeRecord passes the privacy lint with known forbidden strings covering names,
  emails, addresses, line text, memo text, tax ids, and card/instrument text appearing OUTSIDE
  `rawChunks`; a transport-level test asserts amounts/ids/ledger codes never enter `rawChunks`.

## 7. Sync / backfill
- incremental delta: use QuickBooks Online CDC for `window.sinceCursor` when no explicit after/before
  window is supplied. Intuit documents CDC as returning full payloads for entities changed since the
  look-back timestamp, limited to the last 30 days:
  https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/change-data-capture
- cold-start window: use SQL-like `query` requests over transaction entities with
  `MetaData.LastUpdatedTime` lower and upper bounds from `window.after` and `window.before`.
- backfill: query older bounded windows by entity, throttled by orchestrator budget and
  `window.limit`.
- cursor: ISO timestamp. CDC returns the Intuit response `time` as `nextCursor`; query reads return
  the max transaction `MetaData.LastUpdatedTime` or transaction time observed.
- cadence: recent poll can use CDC. Daily reconcile should use bounded query windows to avoid CDC's
  30-day look-back limit.

## 8. Rate limits & pagination
- provider limits: Intuit documents 500 requests per minute per realm ID and 10 requests per second
  per realm ID and app for QuickBooks Online API endpoints. HTTP 429 means throttled and docs say to
  wait 60 seconds before retrying:
  https://developer.intuit.com/app/developer/qbo/docs/learn/rest-api-features
- pagination: query requests use `STARTPOSITION` and `MAXRESULTS`. Intuit documents a default result
  size of 100 and a maximum of 1,000 entities per response:
  https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries
- backoff: surface 429 as `QUICKBOOKS_ONLINE_RATE_LIMITED`; the orchestrator should retry after the
  documented wait period.

## 9. Health check
- API: refresh the OAuth access token, then call CompanyInfo for the stored `realmId`. 401/403 maps to
  `{state:'ACTION_REQUIRED'}`. Other provider errors map to transient `{state:'ERROR'}`.
- BROWSER layout health check: `N/A`, sanctioned API exists.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: the connector uses Intuit's documented OAuth and QuickBooks Online Accounting API. The
  never-browser-if-sanctioned-API rule is honored.

## 11. Error / ACTION_REQUIRED conditions
- `QUICKBOOKS_ONLINE_UNAUTHORIZED` -> `{state:'ACTION_REQUIRED'}`
- `QUICKBOOKS_ONLINE_FORBIDDEN` -> `{state:'ACTION_REQUIRED'}`
- `QUICKBOOKS_ONLINE_RATE_LIMITED` -> transient retry, not reconnect.
- `QUICKBOOKS_ONLINE_PROVIDER_ERROR` -> transient `{state:'ERROR'}`.
- `OAUTH_REFRESH_FAILED` / malformed refresh response -> build or health failure, reconnect if the
  token endpoint reports invalid grant.

## 12. Act semantics (if any actions)
- `N/A`, read-only MVP connector. No ledger-writing actions.

## 13. Test fixtures & golden cases
- recorded fixtures: inline fixture client in
  `packages/connections/src/connectors/__tests__/quickbooks-online-connector.test.ts`.
- golden read cases: `query: { kind: 'payment', workspaceId: 'w1', providerAccountId: 'a1' }` returns
  two payment records with `nextCursor`.
- knownForbiddenStrings: fixture names, emails, address text, invoice line text, memo text, tax id,
  card text, vendor name, vendor email, and bank account ending text.
- negative privacy fixture: a record with a customer email in `derived`, asserted caught by
  `CONTAINS_EMAIL`.
- governed-raw cases: the connector test asserts the transaction text is recoverable from `rawChunks`
  (contiguous `seq`, absent from every other field) and an empty rawChunks array (the key is always
  present) for an amount-only transaction; `quickbooks-online-transport.test.ts` drives a real-shape Intuit `QueryResponse` through
  the extraction and asserts amounts / balances / provider ids / account ledger codes never enter
  `rawChunks` while memo / note / names / line text / `DocNumber` do.

## 14. Open dependencies
- Depends on PR #72 for `ReadQuery` kind `payment` and `EpisodeKind.PAYMENT` foundation. This branch
  is based on `origin/codex/connector-platform-foundation-kinds`, where the `payment` read kind and
  `PAYMENT` enum member already exist.
- This PR adds provider enum values and a migration for `QUICKBOOKS_ONLINE`, which is a persistence
  coordination point and requires human review.
- Intuit production app provisioning is not started. The connector must be labeled `needs-provisioning`
  until section 3b reaches `LIVE`.
