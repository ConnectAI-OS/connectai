# Plan: Mock Provider API Server E2E (real connectors, mock data, real Ollama)

> Goal: run the REAL Gmail / Calendar / Granola connectors against a MOCK provider HTTP server (the Stripe-mock pattern for data sources), so raw provider payloads flow through the genuine transport -> synthesize-and-discard -> derive -> ingest path with REAL local Ollama, then insights fire. This is the faithful upgrade over `scripts/dev/mock-loop-e2e.ts` (which injects a fixture connector read and so skips the transport + synthesize-and-discard boundary).
>
> This document is an IMPLEMENTATION PLAN decomposed for parallel subagents. No em dashes (CLAUDE.md). Status: proposed.

## 1. The key enabler (verified): zero connector code changes

Every provider transport already honors a base-URL override env, exactly like `STRIPE_API_BASE`:

| Provider | Env override | Read at | Default |
|---|---|---|---|
| Gmail | `GMAIL_API_URL` | `packages/connections/src/connectors/server-connectors.ts:207` | `https://gmail.googleapis.com/gmail/v1` |
| Calendar | `GOOGLE_CALENDAR_API_URL` | `packages/connections/src/connectors/calendar/transport.ts:9` | `https://www.googleapis.com/calendar/v3` |
| Granola | `GRANOLA_API_URL` | `packages/connections/src/connectors/granola/transport.ts:23` | `https://public-api.granola.ai/v1` |
| Google OAuth token | `GOOGLE_OAUTH_TOKEN_URL` | `packages/connections/src/oauth/platforms.ts:71,94` | `https://oauth2.googleapis.com/token` |

So: point those four envs at a local mock server and the REAL connectors hit it. No connector edits. The mock server is the only new runtime component; the harness is wiring + assertions.

## 2. Why this is strictly better than the fixture approach

The existing `mock-loop-e2e.ts` hands the pipeline pre-derived `LakeRecord`s, so it never exercises:
- the real HTTP transport (URL building, paging, history cursor),
- the **synthesize-and-discard** boundary (raw subjects/bodies/names -> Ollama summarize -> derived, raw dropped),
- the privacy guarantee end-to-end (raw provider strings must never reach a durable row).

The mock-server approach feeds REAL raw payloads (subjects, bodies, display names, addresses) and asserts none survive durably. That is the privacy posture (`.claude/rules/database.md`) tested for real.

## 3. Token strategy (the one real integration decision)

The connector needs an access token. Two options; the plan picks **B** for the self-contained harness and notes **A** for the dev:stack/browser variant.

- **A. Vault + OAuth-token mock (full fidelity, needs Infisical).** Seed a `ProviderAccount` + `cred_<id>` vault secret holding a dummy `refreshToken`. With `GOOGLE_OAUTH_TOKEN_URL` pointed at the mock, the real `refreshGoogleAccessToken` exchanges the dummy refresh token for a mock access token. Uses `buildLiveSyncEffects` unchanged. Requires dev:stack (Infisical up). Use this for the browser/dev:stack variant (WP3b).
- **B. Mock repository (self-contained, no Infisical).** Bypass `buildServerConnectors`'s vault repository: construct the connector with a mock repository returning a canned token (the `gmail-connector.test.ts` pattern), while transports still hit the mock server via `GMAIL_API_URL`. No vault, no Infisical, throwaway DB only. Use this for the default harness (WP2).

## 4. Architecture

```
scripts/test/provider-mock-server.js   (NEW; Node http, port->stdout like stripe-mock-server.js)
  GET  /gmail/v1/users/me/threads          -> { threads:[{id}] }
  GET  /gmail/v1/users/me/threads/:id?format=full -> full Gmail thread (raw subjects/bodies/names)
  GET  /gmail/v1/users/me/history          -> { history:[...], historyId }
  GET  /gmail/v1/users/me/profile          -> { historyId }
  GET  /calendar/v3/calendars/:id/events   -> { items:[{id,summary,htmlLink,start,end,attendees}] }
  GET  /granola/v1/notes                    -> { items:[{externalId,occurredAt,...}], nextCursor? }
  GET  /granola/v1/notes/:id?include=transcript -> note + raw transcript
  POST /oauth2/token                        -> { access_token, expires_in }   (any refresh token)

scripts/dev/mock-provider-e2e.ts       (NEW; throwaway pgvector + real Ollama, like mock-loop-e2e.ts)
  start mock server, capture port
  set GMAIL_API_URL / GOOGLE_CALENDAR_API_URL / GRANOLA_API_URL / GOOGLE_OAUTH_TOKEN_URL -> mock
  seed Workspace + ConnectorType + Connection + ProviderConnection/ProviderAccount (READY)
  build REAL connectors (Strategy B mock repository) -> syncConnectionCore(real liveDispatch/liveEmbed)
  runInsightPass
  assert: episodes/facts/entities/embeddings; INSIGHTS fired; PRIVACY (no raw subject/body/name/addr durable)
```

The raw payloads the mock returns carry deliberately-recognizable forbidden strings (e.g. subject "Re: Q3 board deck", name "Jane Doe", address "jane.doe@acme.example") so the privacy assertion is a real leak test.

## 5. Subagent work breakdown

Dependency graph: `WP0 -> {WP1a,WP1b,WP1c,WP1d} (parallel) -> WP2 -> {WP3a,WP3b,WP3c} (parallel) -> WP4`.

### WP0. Foundation + shared contract (1 agent, sequential, FIRST)
- Author `scripts/test/provider-mock-server.js` SKELETON: Node `http` server, OS-assigned port written to stdout (copy the port-capture handshake from `scripts/test/stripe-mock-server.js`), a routing table with all routes above returning `501 not-implemented` placeholders, and a `MOCK_FIXTURES` module seam each provider agent fills.
- Author `scripts/dev/mock-provider-e2e.ts` SKELETON: reuse the throwaway-pgvector bootstrap + `check()/phase()` report helpers + DB-counts assertions from `scripts/dev/mock-loop-e2e.ts`; stub the connector-build + sync step with a TODO for WP2.
- Write a short `CONTRACT` block at the top of the mock server documenting, per provider, the EXACT response JSON shape (from the transport parsers) so WP1 agents match it. Read the parsers to get shapes right: Gmail `packages/connections/src/gmail/search.ts` + `thread.ts`; Calendar `calendar/transport.ts`; Granola `granola/transport.ts`.
- Acceptance: `node scripts/test/provider-mock-server.js` boots, prints its port, every route returns 501; `tsx scripts/dev/mock-provider-e2e.ts` boots the DB + mock server and exits cleanly at the WP2 TODO.

### WP1a. Gmail mock endpoints (parallel)
- Fill threads-list, thread-get (`format=full`), history, profile with canned RAW Gmail payloads: base64url-encoded bodies, `From`/`Subject` headers, `internalDate` epoch-ms, `labelIds` (INBOX/SENT to drive direction). At least one INBOUND thread dated > 24h ago (to fire `unanswered_email`) and 2-3 fact-bearing threads (a refund policy, an Acme renewal decision).
- Embed known forbidden strings (subject/body/name/address) for the privacy assertion.
- Acceptance: a direct `curl` of each Gmail route returns shapes that `gmail/search.ts` + `gmail/thread.ts` parse without error (verify by a tiny unit harness or by reading the parser).
- Files: `scripts/test/provider-mock-server.js` (Gmail section only).

### WP1b. Calendar mock endpoints (parallel)
- Fill events-list/get with canned raw events (summary, description, attendees with display names + emails). Acceptance: shapes match `calendar/transport.ts` parsing.

### WP1c. Granola mock endpoints (parallel)
- Fill notes-list + note+transcript with canned raw transcripts + participant handles. Acceptance: shapes match `granola/transport.ts`.

### WP1d. OAuth token mock endpoint (parallel)
- `POST /oauth2/token` returns `{ access_token:"mock-access", expires_in:3600 }` for any body. Acceptance: `refreshGoogleAccessToken` (oauth/refresh.ts) returns ok against it with `GOOGLE_OAUTH_TOKEN_URL` set. (Only needed by Strategy A; build it anyway so the dev:stack variant works.)

### WP2. Harness integration (1 agent, sequential, after WP1)
- Implement Strategy B: build the REAL Gmail connector (and Calendar/Granola) with a mock repository (canned token) + transports honoring `GMAIL_API_URL` etc., OR use `buildServerConnectors({ fetcher })` with a fetcher that injects a fake bearer and lets the env base-URL do the redirect. Pick whichever keeps the MOST real connector code while skipping the vault.
- Drive `syncConnectionCore({ phase:"COLD_START_RECENT" }, { read, dispatch: liveDispatch, embed: liveEmbed, sinks: buildBrainSinks(...), repo: buildSyncStateRepo(...) })` where `read` is the REAL connector read (not a fixture).
- Run `runInsightPass({ workspaceId, deps:{ prisma } })`.
- Acceptance: harness runs green against live Ollama; episodes/facts/embeddings written; >=1 insight fires.

### WP3a. End-to-end privacy assertion (parallel)
- After ingest, scan EVERY durable text column (`BrainFact.statement`, `Chunk.derivedText`, `Summary.summaryText`, `Episode` breadcrumb/metadata, `DerivedEntity`) and assert NONE contains the known forbidden raw strings the mock injected (subjects, bodies, display names, email addresses). This is the real synthesize-and-discard proof.
- Acceptance: assertion present and passing; deliberately planting a raw string in a derived column makes it fail (negative check).

### WP3b. dev:stack + browser variant (parallel, optional, Strategy A)
- Wire the mock server + the four env overrides into `scripts/dev/start-local-stack.sh` behind a flag (e.g. `COBRAIN_MOCK_PROVIDERS=1`), seed a `ProviderAccount` + vault cred with a dummy refresh token, trigger a real `sync-tick`, and confirm the running app + `apps/web/e2e/founder-loop.spec.ts` show mock-ingested insights. Needs Firebase emulator + JRE.
- Acceptance: founder-loop spec green against mock-ingested data.

### WP3c. Docs + run record (parallel)
- Update this plan with a run record (observed counts), and add a `docs/solutions/` note per the learnings convention.

### WP4. Verification (1 agent, sequential, LAST)
- Run `npm run e2e:mock-provider` (new script) end to end, confirm all checks green, and adversarially verify the privacy assertion actually bites (plant-a-leak negative test). Report counts.

## 6. Orchestration shape (how to run the subagents)

A single Workflow with a foundation phase then a fan-out fits cleanly:
1. Phase `foundation`: WP0 (one agent), barrier.
2. Phase `providers`: WP1a-d via `parallel(...)` (4 agents), barrier (they edit disjoint sections of one file, so either give each a labeled region and merge, OR isolate via worktrees and merge sections in WP2).
3. Phase `integration`: WP2 (one agent).
4. Phase `harden`: WP3a-c via `parallel(...)`.
5. Phase `verify`: WP4 (one agent, adversarial).

File-collision note: WP1a-d all touch `provider-mock-server.js`. Cleanest is WP0 defines 4 clearly-separated `// ---- GMAIL ----` regions + a `MOCK_FIXTURES` object with one key per provider, and each WP1 agent fills ONLY its key. If run truly in parallel with `isolation:"worktree"`, WP2 merges the four fixture modules. Simpler: run WP1a-d sequentially-but-fast (they are small), or split fixtures into 4 files (`mock-fixtures/{gmail,calendar,granola,oauth}.js`) so there is no shared file at all (recommended).

## 7. Risks

- **Response-shape drift.** The mock must match what the transport parsers expect exactly (base64url bodies, `internalDate` as string ms, `labelIds`, paging cursors). Mitigation: WP1 agents READ the parser before writing the fixture; WP0 captures shapes in the CONTRACT.
- **Ollama nondeterminism.** Assert structural invariants (`>= 1` fact, insight fired), per the existing harness.
- **Token path.** Strategy B (mock repository) is the lowest-friction; only reach for Strategy A (vault + token mock) for the dev:stack/browser variant.
- **Direction -> insight.** Gmail `labelIds`/headers must yield an INBOUND last message > 24h old or no `unanswered_email` fires. WP1a owns this.

## 8. Deliverables

1. `scripts/test/provider-mock-server.js` + `scripts/test/mock-fixtures/{gmail,calendar,granola,oauth}.js`.
2. `scripts/dev/mock-provider-e2e.ts` + `npm run e2e:mock-provider`.
3. (Optional) dev:stack `COBRAIN_MOCK_PROVIDERS=1` wiring + green Playwright founder-loop.
4. Run record here + a `docs/solutions/` note.
5. A PR (stacked on, or following, the billing-kill-switch PR #75).

## 8b. Run record (WP0 + WP2 spine, implemented + green)

WP0 (scaffold) and WP2 (integration spine) are DONE and verified green via `npm run e2e:mock-provider` on 2026-06-04, against live Ollama (`qwen3.5:latest` + `mxbai-embed-large`).

Files shipped:
- `scripts/test/provider-mock-server.js` (Gmail fully implemented; Calendar/Granola routes are 501 seams; OAuth token route implemented). CONTRACT block documents every provider's response shape.
- `scripts/test/mock-fixtures/gmail.js` (real raw payloads + exported `KNOWN_FORBIDDEN`), plus `calendar.js` / `granola.js` STUBS for the fan-out, and `oauth.js`.
- `scripts/dev/mock-provider-e2e.ts` (`npm run e2e:mock-provider`).

Observed (Gmail, real connector -> mock server -> real Ollama): episodes=4, chunks=4, embeddings=4 (=chunks), facts=7, entities=4, summaries=4. PRIVACY: scanned 15 planted forbidden raw strings (subject "Re: Q3 board deck", "Jane Doe", "jane.doe@acme.example", raw bodies) across every durable derived column, 0 leaks; the negative check plants a leak into a durable Chunk, confirms the scan catches it, then removes it (the assertion truly bites). Insights: unanswered_email (72h + 96h) + quiet_thread; idempotent re-run created 0.

Implementation note: `buildGmailTransports` is not exported from `server-connectors.ts`, so the harness inlines an identical copy (same `GMAIL_API_URL` override behavior, real fetch-backed ports). Everything else (read/parse/synthesize-and-discard via `makeOllamaGmailSynthesize`, `liveDispatch`/`liveEmbed`, `buildBrainSinks`, `syncConnectionCore`, `runInsightPass`) is the production code path. Consider exporting `buildGmailTransports` in the fan-out to drop the copy.

### Fan-out (WP1b Calendar + WP1c Granola): DONE + green (2026-06-04)

All three providers now ingest through their REAL connectors against the mock server with real Ollama. Verified green (parent re-ran):
- Gmail: 4 episodes / ~8 facts / 4 entities / 4 summaries; insights fire + idempotent.
- Calendar: 3 episodes / 9 facts / 3 entities / 3 summaries (board meeting ARR target, $48k renewal, etc.).
- Granola: 2 episodes / 2-6 facts / 2 entities / 2 summaries (v2 launch, 20% discount tier decisions).
- PRIVACY: 33 planted forbidden raw strings across all three providers, 0 leaks in any durable column; negative check bites.
- Calendar/Granola insights are NOT asserted (the detectors are EMAIL_THREAD-specific).

Strategy-B wiring: the harness builds `CalendarConnector` over the real `createCalendarTransport` and `GranolaConnector` over the real `createGranolaTransport({apiKey})`, both pointed at the `*_API_URL` overrides, with a mock token (no vault). Like the Gmail spine, it inlines minimal builders rather than `buildServerConnectors`/`buildGranolaConnector` (which require Infisical).

LATENT PRODUCTION BUG SURFACED (needs a separate fix): `precomputeCalendarSynthesisCache` keys events on the attendee-OBJECT count, but `CalendarConnector.read` looks up `attendeeCount = attendeeIdentifiers(...).length` (email + displayName per attendee, i.e. ~2x), so every cache lookup MISSES and calendar synthesis silently falls back to the body-free count summary (0 facts extracted) in PRODUCTION. The existing `calendar-cross-source.integration.test.ts` does not catch this (it never asserts fact extraction). The harness works around it by building the cache with the connector's identifier-count semantics so real Ollama prose flows. FOLLOW-UP: align the cache key in `precomputeCalendarSynthesisCache` with `CalendarConnector`'s attendee-identifier count (see `calendar-connector.ts:227-234`), and add a fact-extraction assertion to the calendar integration test.

REMAINING: WP3b dev:stack/Playwright variant (Strategy A), WP3c docs/solutions note.

## 9. Open decision

- Run all of WP1-WP4 now via the subagent workflow (recommended: split fixtures into 4 files so there is no shared-file collision), or build WP0+WP2 inline first and fan out only the provider fixtures? The fan-out is most valuable for the four provider fixture sets (independent, shape-matching grunt work).
