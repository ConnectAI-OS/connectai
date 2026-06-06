# Connector Spec: Zoom

## 0. Contract conformance
Conforms to `@connectai/connectors-core`. `read()` returns a `ReadResult` with `LakeRecord[]`: each
record carries a synthesized `derived` line plus the durable raw transcript substrate on `rawChunks`
(GOVERNED-RAW, database rules section 2, allowed durable: chunked raw provider content). Raw transcript
text never appears in any NON-`rawChunks` field. `read()` honors `query.window` and returns an advanced
`nextCursor` watermark. The dotted read kind maps to `EpisodeKind.MEETING_TRANSCRIPT` at the persistence
boundary.

## 1. Identity
- connectorId: `zoom`
- displayName: `Zoom`
- provider (breadcrumb.provider): `ZOOM`
- status: `BUILT`

## 2. Mechanism (HARD RULE GATE)
- mechanism: `API`
- Sanctioned API exists?: `YES`
  - OAuth 2.0: https://developers.zoom.us/docs/integrations/oauth/
  - List user recordings: `GET /users/{userId}/recordings`
  - Get meeting transcript: `GET /meetings/{meetingId}/transcript`
  - API base: `https://api.zoom.us/v2`
- DECISION: Zoom has sanctioned REST APIs for cloud recordings and meeting transcripts, so browser
  automation is forbidden. The connector uses OAuth and REST only.

## 3. Auth model
- session kind: `OAUTH_TOKEN`
- auth requirement: `OAUTH standard`
- capabilities().scopes value:
  - `user:read:user`
  - `cloud_recording:read:list_user_recordings`
  - `cloud_recording:read:meeting_transcript`
- New scopes / new secrets / new vault access beyond standard?: `YES`, new Zoom OAuth client secret,
  per-user Zoom refresh token, and Zoom recording scopes.
- Vault custody: platform client credentials live in the platform secret manager. Per-user refresh
  tokens live only in the vault under `cred_<id>`. The DB holds credential metadata only.
- Token refresh: Zoom OAuth refresh token grant against `https://zoom.us/oauth/token`. Access tokens
  expire after one hour.

## 3b. Provider provisioning (HUMAN work, out-of-band, blocks ACTIVATION not merge)
- One-time platform app registration (OAUTH): create a Zoom General OAuth app in Zoom App Marketplace,
  configure redirect URI(s) for `/oauth/zoom/callback`, request and justify the exact scopes above,
  store `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET` in platform secrets, and configure any required
  deauthorization settings before production distribution.
- Per-user onboarding: user authorizes the Zoom OAuth app. Some accounts may require Marketplace admin
  pre-approval before a user can authorize the app.
- Preconditions / gating: the account must have Pro or higher cloud recording support, cloud recording
  enabled, and audio transcription enabled. Transcript availability is delayed until Zoom finishes
  processing. The connector only ingests downloadable transcripts.
- Approval / review lead time: public or unlisted Marketplace apps undergo Zoom app review, including
  scope evaluation and security review. Private and beta apps do not require Marketplace review but are
  not a production distribution path for external customers.
- Provisioning status: `NOT_STARTED`

## 4. Capabilities
- reads: `[ 'meeting.transcript' ]`
- actions: `[]`
- per read kind -> EpisodeKind at persistence: `meeting.transcript -> MEETING_TRANSCRIPT`

## 5. Record mapping (per read kind)
- Provider unit -> one LakeRecord: one downloadable Zoom meeting transcript for one cloud recording.
- kind: `meeting.transcript`
- externalId RULE: the Zoom meeting instance UUID, or the meeting id when UUID is absent.
- occurredAt: Zoom transcript created time when present, otherwise meeting start time.
- participantsHash basis: VTT speaker labels plus host id, collapsed into one opaque digest. Those
  labels/names/emails do not appear in any NON-`rawChunks` field (they live verbatim only on the durable
  raw transcript carried by `rawChunks`).
- breadcrumb: `{ provider: "ZOOM", externalId, permalink }`, where permalink is a sanitized Zoom
  `share_url` or recording play URL when available. Query strings and fragments are dropped before
  persistence so passcodes or access parameters never become durable.
- rawChunks: the cleaned, token-windowed raw transcript (meeting topic + diarized VTT turns) emitted via
  the shared `windowRawText`. This is the durable recall substrate; it is the ONLY field carrying raw.
- derived text: synthesized meeting decisions, action items, customer context, and follow-ups. It must
  not echo transcript text, meeting topic, names, emails, or snippets.

## 6. Privacy mapping (GOVERNED-RAW) -- BINDING
- Derived durably (in `derived`): non-verbatim decisions, action items, sales call context, objections,
  commitments, and follow-up state.
- Durable raw (on `rawChunks` only): the cleaned, token-windowed transcript VTT text and meeting topic.
  This is the governed retrieval substrate (database rules section 2): encrypted at rest, workspace-RLS
  isolated, never trained on, retention-controlled, one-tap purgeable. Speaker labels / display names /
  emails appearing inside the transcript are carried here too (as part of the raw body), never copied
  into a NON-`rawChunks` field.
- Never durable anywhere: the Zoom OAuth access/refresh token, the secret-bearing `download_url`, and
  recording-share passcodes (stripped from the permalink). These are used in-transport only.
- Confirm: the emitted LakeRecord passes the privacy lint (which exempts the `rawChunks` subtree),
  including known forbidden raw strings and a negative privacy case, plus a rawChunks reconstruction
  assertion and an empty-transcript omission case.

## 7. Sync / backfill
- incremental delta: `window.sinceCursor` is treated as an opaque Zoom cursor. The cursor contains a
  transcript-created watermark plus same-day processed meeting ids so capped batches can resume within
  a Zoom recording date.
- cold-start window: the orchestrator supplies `window.after`; the transport sends Zoom `from`.
- backfill: the orchestrator pages older windows. The connector drains Zoom `next_page_token` pages
  within each requested window.
- cursor: opaque `zoom:v1:` cursor returned in `nextCursor`. Older ISO cursors are still accepted for
  compatibility.
- cadence: standard connector sync cadence. Real-time webhooks are not used in v1.

## 8. Rate limits & pagination
- provider limits: the recording list and transcript endpoints are documented with `MEDIUM` rate limit
  labels. Zoom rate limits vary by account plan. Pro accounts allow lower per-second throughput than
  Business+ accounts.
- pagination: `GET /users/me/recordings` uses `page_size` and `next_page_token`; Zoom documents token
  expiry at 15 minutes.
- backoff: surface 429 as `ZOOM_RATE_LIMITED`; the sync loop should back off and retry later.

## 9. Health check
- API: refresh a Zoom access token, then call `GET /users/me`.
- BROWSER layout health check: `N/A`, API connector.

## 10. ToS posture
- tosRisk: `LOW`
- ToS notes: uses sanctioned OAuth and REST APIs only. Browser automation is not used because an
  official API exists.

## 11. Error / ACTION_REQUIRED conditions
- `ZOOM_UNAUTHORIZED`, `ZOOM_FORBIDDEN`, `OAUTH_REFRESH_FAILED`: `ACTION_REQUIRED`.
- `ZOOM_RATE_LIMITED`, `ZOOM_PROVIDER_ERROR`, `ZOOM_PROVIDER_UNREACHABLE`: transient `ERROR` or retry.
- `ZOOM_TRANSCRIPT_NOT_READY`, `ZOOM_TRANSCRIPT_MISSING`: skip that meeting for this pass.

## 12. Act semantics (if any actions)
N/A, Zoom is read-only in this PR.

## 13. Test fixtures & golden cases
- recorded fixtures: inline synthetic fixture client in `zoom-connector.test.ts`.
- golden read cases: `read({ kind: "meeting.transcript", workspaceId, providerAccountId })` returns a
  single derived Zoom transcript LakeRecord and a non-empty cursor.
- knownForbiddenStrings: raw speaker names, meeting topic, host email, speaker handles, and transcript
  text from the fixture.
- negative privacy fixture: a record that leaks the raw transcript trips `VERBATIM_LEAK`.

## 14. Open dependencies
- Zoom OAuth app provisioning and review are not done.
- Real provider testing is blocked until Zoom credentials are vaulted and a test account has cloud
  recording plus audio transcription enabled.
- Query proof status is blocked until live or mock ingestion proof can run with Zoom data in the
  downstream query fixture path.
- No new `ReadQuery` kind is needed. No new `EpisodeKind` member is needed.

## Research notes
- Zoom OAuth docs state General OAuth apps exchange authorization codes at `https://zoom.us/oauth/token`,
  return one-hour access tokens, and support refresh tokens:
  https://developers.zoom.us/docs/integrations/oauth/
- Zoom API docs list cloud recordings at `GET /users/{userId}/recordings`, allow `me` for user-level
  apps, require Pro or higher with cloud recording enabled, use `next_page_token`, and advertise granular
  scope `cloud_recording:read:list_user_recordings`:
  https://developers.zoom.us/docs/api/meetings/
- Zoom API docs expose `GET /meetings/{meetingId}/transcript`; `can_download` gates whether
  `download_url` is returned. Download uses the user's OAuth access token:
  https://developers.zoom.us/docs/api/meetings/
- Zoom support docs state audio transcripts require Pro, Business, Education, or Enterprise, cloud
  recording enabled, and audio transcription enabled. Transcript processing may finish after the cloud
  recording itself becomes available:
  https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0064927
- Zoom distribution docs state public and unlisted Marketplace apps undergo app review, including scope
  evaluation and security review; private and beta apps do not require that review:
  https://developers.zoom.us/docs/distribute/app-review-process/
