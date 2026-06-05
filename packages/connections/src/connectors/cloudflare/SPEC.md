# Connector Spec: Cloudflare

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` is synthesize-and-discard and returns a `ReadResult`
with derived `LakeRecord` rows only. It honors `query.window` through the injected Cloudflare client and
returns `nextCursor`.

## 1. Identity
- connectorId: `cloudflare`
- displayName: `Cloudflare`
- provider: `CLOUDFLARE`
- status: `BUILT`

## 2. Mechanism
- mechanism: `API`
- Sanctioned API exists?: `YES`, Cloudflare REST API and GraphQL Analytics API.
- Decision: use sanctioned APIs only. Browser automation is forbidden because Cloudflare exposes APIs.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `API_KEY_PASTE`, a scoped Cloudflare API token used as an opaque vaulted credential.
- capabilities().scopes value: `Zone Read`, `Zone Settings Read`, `DNS Read`, `SSL and Certificates Read`, `Analytics Read`, `Firewall Services Read`, `Account Settings Read`.
- New scopes / new secrets / new vault access beyond standard?: `YES`, Cloudflare read-only API token.
- Vault custody: token lives in the vault under `cred_<id>`. The DB stores only the credential key.
- Token refresh: `N/A`, API tokens are rotated by the user/provider console.

## 3b. Provider provisioning
- One-time platform app registration: `N/A` for API-token MVP.
- Per-user onboarding: user creates a Cloudflare custom API token with read-only permissions, scopes it to selected accounts/zones, and connects it to ConnectAI for vaulting.
- Preconditions / gating: analytics, audit logs, WAF data, or security events may depend on customer plan and enabled Cloudflare products.
- Approval / review lead time: instant for token creation, plan-gated data availability may vary.
- Provisioning status: `NOT_STARTED`.

## 4. Capabilities
- reads: `issue.item`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `issue.item -> ISSUE_TRACKER_ITEM`

## 5. Record mapping
- Provider unit -> one LakeRecord: one derived infrastructure, security, analytics, or audit finding.
- kind: `issue.item`
- externalId RULE: stable source prefix plus Cloudflare account/zone/event id.
- occurredAt: event, audit, or analytics window timestamp.
- participantsHash basis: transient actor ids or account handles, hashed and discarded.
- breadcrumb: Cloudflare dashboard URL when available.
- derived text: non-verbatim finding summary, severity, risk, and recommended business action.

## 6. Privacy mapping
- Derived durably: risk level, affected product area, operational impact, recommended owner action.
- Dropped after synthesis: IPs, user agents, request paths, raw URLs, actor names, actor emails, audit log text, firewall samples, and raw event payloads.
- Confirm: harness fixtures assert forbidden raw strings are absent.

## 7. Sync / backfill
- incremental delta: provider cursor or timestamp watermark per account/zone/source.
- cold-start window: recent findings from selected zones.
- backfill: older event windows under rate limits and plan limits.
- cursor: serialized timestamp or provider cursor returned as `nextCursor`.
- cadence: source-dependent polling by ingestion orchestrator.

## 8. Rate limits & pagination
- provider limits: Cloudflare API and GraphQL Analytics throttling.
- pagination: REST result pages, GraphQL windows, or audit log cursors depending on source.
- backoff: respect 429 and provider retry headers.

## 9. Health check
- API: validate token or list accessible accounts/zones through injected client.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: sanctioned read-only API usage only. No scraping and no write actions.

## 11. Error / ACTION_REQUIRED conditions
- Unauthorized token, forbidden zone/account, missing read permission, or token revocation maps to `ACTION_REQUIRED`.
- Provider throttling and 5xx map to `ERROR`.

## 12. Act semantics
- `N/A`, read-only only. No cache purge, DNS edit, WAF edit, SSL edit, or zone-setting mutation.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `cloudflare-connector.test.ts`.
- golden read cases: security event and audit-log finding.
- knownForbiddenStrings: raw event text, IP, user agent, URL path, actor name, actor email, and actor id.
- negative privacy fixture: actor email leak caught by privacy lint.

## 14. Open dependencies
- Live Cloudflare client and token vault wiring are required before real workspace activation.
- No new `ReadQuery` kind or `EpisodeKind` migration is needed.
