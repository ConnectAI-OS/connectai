# Connector Spec: GitHub

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns a `ReadResult`
(`{ records, nextCursor }`) carrying `LakeRecord[]` values. Under GOVERNED-RAW (database rules
section 2) each record carries a synthesized `derived` line, an opaque `breadcrumb`
(`{ provider, externalId }`, permalink omitted), a single opaque `participantsHash`, and the durable
raw substrate on `rawChunks` (token-windowed issue/PR title + body). Raw provider text lives ONLY on
`rawChunks`, never on `derived` / `breadcrumb` / `participantsHash`. `read()` honors
`query.window` (`sinceCursor`, `after`, `before`, `limit`) and returns the advanced `nextCursor`.
The dotted read kind is mapped to `EpisodeKind.ISSUE_TRACKER_ITEM` at the persistence boundary by
the ingestion orchestrator, not by the connector.

## 1. Identity
- connectorId: `github`
- displayName: `GitHub`
- provider (breadcrumb.provider): `GITHUB`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`, GitHub REST API, `https://docs.github.com/en/rest`
- DECISION: GitHub exposes sanctioned REST and GraphQL APIs. This connector uses REST only. Browser
  automation is forbidden because a sanctioned API exists.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH non-standard`, GitHub App installation token
- capabilities().scopes value: `['metadata:read', 'issues:read', 'pull_requests:read']`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new provider enum, new
  `GITHUB_APP` credential type, new per-workspace `cred_<id>` payload, and a platform vault secret
  for the GitHub App id and private key.
- Vault custody: the per-workspace secret lives under `cred_<id>` and stores only
  `{ provider: 'github', installationId, scopes }`. The DB holds only the vault key plus
  non-sensitive metadata. The platform App id and private key live in a separate vault secret named
  `github_app` by default, overrideable by `GITHUB_APP_SECRET_NAME`. Tokens are minted on demand and
  are never stored in the DB.
- Token refresh: GitHub App installation access tokens expire after one hour. The live factory signs
  a short-lived app JWT, then creates a fresh installation token with
  `POST /app/installations/{installation_id}/access_tokens` for reads and health checks.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration: create a GitHub App in the GitHub developer settings, configure
  the setup URL or installation callback used by ConnectAI, request read-only `Metadata`, `Issues`,
  and `Pull requests` repository permissions. Do not request `Contents` for V1 unless a later feature
  proves it is needed. Generate the App private key and vault `{ appId, privateKey }` in `github_app`
  or the secret named by `GITHUB_APP_SECRET_NAME`. Owner: human platform operator.
- Per-user onboarding: an owner installs the GitHub App on an organization or user account and grants
  repository access. The owner then connects the installation id through the ConnectAI GitHub connect
  endpoint. ConnectAI validates the installation by minting an installation token and listing one
  accessible repository.
- Preconditions / gating: organization owners may need to approve the GitHub App installation. Private
  repositories require the installation to be granted access. Enterprise policy may restrict third
  party GitHub Apps.
- Approval / review lead time: usually instant for private/internal use, longer if a public marketplace
  listing or enterprise app approval is required. Human platform operator owns the submission.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'issue.item' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `issue.item -> ISSUE_TRACKER_ITEM`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one GitHub issue or pull request.
- kind: `issue.item`
- externalId RULE: prefer GitHub `node_id`; fallback to numeric API id; fallback to
  `<repo-node>:<issue|pull_request>:<number>`.
- occurredAt: item `updated_at`, or `merged_at` / `closed_at` / `created_at` when more specific.
- participantsHash basis: GitHub user node ids for author, assignees, and requested reviewers. Logins
  are used only as a last-resort transient hash input and are never durable.
- breadcrumb: `{ provider: 'GITHUB', externalId: <opaque item id> }`. GitHub `html_url` values are
  omitted from the breadcrumb because owner and repository names are raw provider names; grounding
  cites the durable `rawChunks` directly (database rules section 6).
- derived text: constrained issue or pull-request signal, including item type, state, priority enum,
  blocker enum, stale enum, label count, comment count, review signal counts, and PR size counts when
  available. It never includes title text, body text, comments, review text, code snippets, commit
  messages, names, emails, branch names, or repo names.

## 6. Privacy mapping (synthesized vs governed-raw), BINDING
- Synthesized into `derived`: status, priority enum, blocker enum, stale enum, throughput signal,
  review load counts, merge state, label count, and code-change size counts. Never raw text.
- Durable raw on `rawChunks` ONLY (GOVERNED-RAW, database rules section 2, allowed durable: chunked
  raw provider content): issue/PR title + body, token-windowed via the shared `windowRawText`. Raw
  text never appears on `derived` / `breadcrumb` / `participantsHash`.
- Not fetched at all (so never durable anywhere): PR diffs, code snippets, commit messages, review
  bodies, per-comment provider ids. Author logins / display names / emails are hashed into the opaque
  `participantsHash` (or appear inside `rawText` -> `rawChunks` only when embedded in title/body).
- Confirm: emitted `LakeRecord` values pass the privacy lint: no forbidden fields, no email outside
  `rawChunks`, no verbatim raw on a non-`rawChunks` field, and opaque `participantsHash`.

## 7. Sync / backfill
- incremental delta: `window.sinceCursor` is an ISO `updated_at` watermark. Issues use REST `since`.
  Pull requests are sorted by `updated` descending and filtered locally until the lower bound is hit.
- cold-start window: use the orchestrator supplied `window.after` and `window.limit`.
- backfill: the orchestrator walks older windows under budget. The transport drains provider pages
  within each bounded window.
- cursor: maximum drained `updated_at`, serialized as ISO. If a capped read has not drained all
  records above the prior lower bound, the transport returns a compound JSON cursor with the original
  lower bound, the high watermark, and already returned opaque item ids. After the window is drained,
  `ReadResult.nextCursor` advances to the high watermark ISO string.
- cadence: same generic connector-platform cadence as other API connectors.

## 8. Rate limits & pagination
- provider limits: GitHub App installation tokens have a minimum REST limit of 5,000 requests per
  hour, with higher limits for some Enterprise Cloud installations and scaling for larger
  installations. Secondary rate limits may still apply.
- pagination: REST endpoints use `per_page` and `page`, with `per_page` capped at 100. The transport
  follows `Link: rel="next"` and also honors `window.limit`.
- backoff: 429 and rate-limited 403 responses surface as transient provider errors. The loop owns
  retry/backoff cadence.

## 9. Health check
- API: mint an installation token, then `GET /installation/repositories?per_page=1`. Success maps to
  `HEALTHY`. 401, 403, or 404 maps to `ACTION_REQUIRED`. Rate limits and network faults map to
  `ERROR`.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: uses sanctioned GitHub REST APIs and GitHub App installation tokens. Browser automation
  is forbidden and not implemented.

## 11. Error / ACTION_REQUIRED conditions
- `GITHUB_INSTALLATION_NOT_FOUND`, `GITHUB_UNAUTHORIZED`, or `GITHUB_FORBIDDEN` in health checks
  -> `{ state: 'ACTION_REQUIRED' }`.
- `GITHUB_INSTALLATION_TOKEN_FAILED`, `GITHUB_RATE_LIMITED`, `GITHUB_PROVIDER_ERROR`, malformed
  provider responses, or network failure
  -> transient `{ state: 'ERROR' }`.

## 12. Act semantics (if any actions)
- `N/A`, read-only MVP. No comments, closes, labels, review submissions, branch operations, or merges
  are exposed.

## 13. Test fixtures & golden cases
- recorded fixtures: inline offline fixture client in `github-connector.test.ts`.
- golden read cases: `read({ kind: 'issue.item', workspaceId, providerAccountId, window })` returns
  at least one issue record and one pull request record with an ISO `nextCursor`.
- knownForbiddenStrings: raw issue title/body/comment, raw PR title/body/review text, raw code diff,
  raw commit message, participant handles, display names, and email examples.
- negative privacy fixture: a GitHub issue record that leaks an email or raw title in `derived` is
  asserted to trip the privacy lint.

## 14. Open dependencies
- Human provisioning is not started. A real workspace cannot connect until a human creates and installs
  the GitHub App and vaults the platform App id and private key.
- `issue.item` already exists in `ReadQuery`, no new `ReadQuery` kind is added here.
- `EpisodeKind.ISSUE_TRACKER_ITEM` already exists, no new operational `EpisodeKind` is added here.
- New provider enum, account kind, credential type, API route, and vault access are human-gated and
  require PR labels `needs-human` and `needs-provisioning`.
