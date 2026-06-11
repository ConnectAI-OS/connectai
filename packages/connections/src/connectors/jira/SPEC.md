# Connector Spec: Jira

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` synthesizes derived work-item facts AND emits the
human-readable raw (issue summary + description + comment bodies) on the governed `rawChunks` field
(GOVERNED-RAW, database rules section 2, allowed durable: chunked raw provider content); raw appears
nowhere else. It returns a `ReadResult` carrying `LakeRecord[]`, honors `query.window`, and returns
`nextCursor` for the orchestrator.

## 1. Identity
- connectorId: `jira`
- displayName: `Jira`
- provider (breadcrumb.provider): `JIRA`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, Jira Cloud REST API v3 and Jira Software Cloud REST API:
  https://developer.atlassian.com/cloud/jira/platform/rest/v3/
  https://developer.atlassian.com/cloud/jira/software/rest/
- DECISION: Atlassian provides sanctioned Jira Cloud APIs and OAuth 2.0 3LO. Browser automation is
  forbidden.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`
- capabilities().scopes value:
  `offline_access`, `read:issue-details:jira`, `read:comment:jira`, `read:comment.property:jira`,
  `read:project:jira`, `read:project-role:jira`, `read:group:jira`,
  `read:field.default-value:jira`, `read:field.option:jira`, `read:field:jira`,
  `read:board-scope:jira-software`, `read:sprint:jira-software`, `read:epic:jira-software`,
  `read:jql:jira`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new Atlassian OAuth client
  credentials and Jira read scopes. Gate B stop reason: `new scope/secret/vault access: Atlassian Jira
  OAuth client plus Jira read scopes`.
- Vault custody: user refresh token lives in the vault under `cred_<id>`. DB holds only the vault key
  and non-sensitive connection metadata. Access tokens are not persisted.
- Token refresh: `POST https://auth.atlassian.com/oauth/token` with `grant_type=refresh_token`.
  Atlassian rotating refresh tokens are written back to the same vault secret when returned.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): In the Atlassian developer console, create an OAuth 2.0
  3LO app for ConnectAI, configure redirect URI(s) such as
  `https://api.<domain>/oauth/jira/callback`, request the exact scopes above, and store
  `JIRA_CLIENT_ID` plus `JIRA_CLIENT_SECRET` in the platform secret store. Atlassian docs:
  https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
- Per-user onboarding (what the USER does): Click Connect Jira, approve Atlassian OAuth consent, and
  choose an accessible Jira Cloud site. ConnectAI resolves `cloudId` through
  `GET https://api.atlassian.com/oauth/token/accessible-resources`.
- Preconditions / gating: User must have Jira project browse permission for issues and any
  issue-level security needed for comments. Jira Software board or sprint data requires Jira Software
  availability and granted software scopes.
- Approval / review lead time: Atlassian OAuth app creation is operator-owned. External distribution
  may require Atlassian review or marketplace work if ConnectAI is distributed broadly.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'issue.item' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `issue.item -> ISSUE_TRACKER_ITEM`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one Jira issue with comments and epic context.
- kind: `issue.item`
- externalId RULE: `cloudId + ':' + issue.id`
- occurredAt: Jira `updated`, falling back to `created`.
- participantsHash basis: Atlassian `accountId` values from assignee, reporter, creator, comment
  author, and comment update author, reduced to an opaque SHA-256 digest. No names or emails leak
  through the handle.
- breadcrumb: `{ provider: 'JIRA', externalId, permalink: siteUrl + '/browse/' + issueKey }`
- derived text: bounded work-item facts: status category, priority band, blocker signal, issue type,
  sprint state, epic external id, comment count, and synthesized decision facts.
- rawChunks (GOVERNED-RAW): token-windowed issue summary + description (ADF flattened to text) +
  comment bodies, the durable retrieval substrate (database rules section 2). An empty array when the
  issue carries no body text. Carries the raw text and nothing else; account ids, status codes, and pure
  ids stay off it.

## 6. Privacy mapping (governed-raw vs derived) -- BINDING
- Governed-raw durable (GOVERNED-RAW, database rules section 2): the issue summary, description (ADF
  flattened to text), and comment bodies are durably carried, but ONLY on `rawChunks` (the encrypted,
  workspace-isolated, purgeable retrieval substrate). They appear in no other field.
- Derived durably: status category, priority band, blocker signal, issue type, sprint state, epic
  external id, comment count, and non-verbatim decision or project facts.
- Kept OFF rawChunks and every field: Atlassian account ids (only their SHA-256 digest survives via
  participantsHash), media / attachment URLs and ADF media-node ids (never extracted by the ADF text
  walker), and pure status / priority codes.
- Confirm: the emitted LakeRecord passes privacy lint; the governed-raw test proves the summary +
  comment text reconstruct from `rawChunks` and that raw, emails, and account ids appear nowhere else.

## 7. Sync / backfill
- incremental delta: enhanced JQL search filtered by `updated > window.sinceCursor`.
- cold-start window: `window.after` lower bound, with optional connection-level JQL filter.
- backfill: older windows can be requested by the orchestrator with bounded `after` and `before`.
- cursor: max issue `updated` timestamp observed, serialized ISO string as `nextCursor`.
- cadence: same generic connector sync cadence as other API connectors.

## 8. Rate limits & pagination
- provider limits: Atlassian returns HTTP 429 for rate limiting. The connector surfaces
  `JIRA_RATE_LIMITED` for upstream backoff.
- pagination: enhanced search uses `nextPageToken`; comments use `startAt` and `maxResults`.
- backoff: orchestrator retry and backoff should honor provider 429.

## 9. Health check
- API: refresh token, then `GET /rest/api/3/myself` through
  `https://api.atlassian.com/ex/jira/{cloudId}`.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: sanctioned Atlassian APIs and OAuth 2.0 3LO are used. Browser automation is not used.

## 11. Error / ACTION_REQUIRED conditions
- `JIRA_UNAUTHORIZED`, `JIRA_FORBIDDEN`, `JIRA_MISSING_SCOPE` -> `{state:'ACTION_REQUIRED'}`.
- `JIRA_RATE_LIMITED`, `JIRA_PROVIDER_ERROR` -> transient `{state:'ERROR'}` or AppResult error for
  retry.

## 12. Act semantics (if any actions)
- N/A. Jira is read-only in this PR.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture in
  `packages/connections/src/connectors/__tests__/jira-connector.test.ts`.
- golden read cases: `{ kind: 'issue.item', workspaceId: 'w1', providerAccountId: 'a1' }` returns one
  privacy-clean Jira issue record with `nextCursor`.
- knownForbiddenStrings: raw issue summary, description, comment text, display names, emails, and
  account ids.
- negative privacy fixture: a derived field leaking an email is rejected by privacy lint.
- API eval mock data: `apps/api/test/eval/fixture-brain.ts` seeds a Jira connector type, READY Jira
  connections, two derived `ISSUE_TRACKER_ITEM` episodes, Jira chunks with deterministic fixture
  embeddings, and an approved Jira blocker fact.
- local query proof: `OLLAMA_MODEL=qwen2.5:latest npx tsx scripts/dev/prove-jira-ollama.ts` proves a
  local Ollama agent can answer from Jira-only mock data and from Jira plus preexisting mocked Gmail
  and Google Calendar data. Proof is stored at
  `~/.agentic-workflow/joi-fairshare-cobrain-os/query-proofs/85-jira-ollama.json`.

## 14. Open dependencies
- Provider provisioning is `NOT_STARTED`.
- This connector depends on the foundation branch that already includes `ReadQuery.kind =
  'issue.item'` and `EpisodeKind.ISSUE_TRACKER_ITEM`.
- Jira custom field ids for sprint and epic are site-dependent. The transport parses standard keys and
  common custom field fallbacks, and keeps only normalized sprint state and epic external id durable.
