# DESIGN: Cohesive, self-correcting, connection-aware query planner

> Status: approved design (2026-06-08), ready for staged implementation via /specToProvenPR.
> No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses.
> Governed-raw posture and the durable-table rules in `.claude/rules/database.md` are binding for
> every change here. This spec touches the QUERY path (read-only over the curated q_* views plus the
> recall layer), not the durable write path, so it adds no new durable columns.

## 1. Problem

A natural-language question fails in BOTH the web UI chat (`POST /query`) and the MCP `ask` tool with
the message "I could not turn that into a supported query." Concrete repro:

```
{ "question": "What meetings or events do I have coming up on my calendar over the next two weeks?" }
-> "I could not turn that into a supported query."
```

Both surfaces share one router (`apps/api/src/application/services/query/router.ts`). The diagnosis
(four parallel code investigations, 2026-06-08) found this is not one bug but a cluster of
design gaps in the query-planning layer:

1. **Fail-hard, not fail-soft.** The model builds a `structured_query` DSL spec; `compileStructuredQuery`
   (`apps/api/src/application/services/query/tools/compile-structured-query.ts`) rejects it with a
   precise typed error, but the tool body swallows that error and returns a generic decline
   (`apps/api/src/application/services/query/tools/structured-query.ts:227-235`). The router only
   re-plans on a tool DISPATCH error (`router.ts:580-589`), never on this typed compile decline, so
   the planner gets one shot and the real cause is hidden from both the loop and the user.
2. **Hardcoded provider routing.** The classifier prompt hardcodes
   `email -> provider=GMAIL` AND `meeting/calendar -> provider=GOOGLE_CALENDAR`, and even instructs
   "filter on provider, NOT on kind" (`router.ts:162-170`). This breaks the instant a workspace
   connects Outlook/Microsoft 365 (which also produces `CALENDAR_EVENT`), Calendly, or Zoom. The
   provider-agnostic dimension is the episode `kind`, which the compiler already supports
   (`= ANY($n::"EpisodeKind"[])`).
3. **No connection awareness.** The planner does not know which connections a workspace actually has,
   so it cannot ground queries in what is connected, cannot answer "what's connected?", and cannot
   tell a user that the capability they asked about (a calendar) is simply not set up.
4. **No content-listing home + titles are not in the structured layer.** The desired answer is a LIST
   of upcoming events with titles and times. `q_episodes` (`packages/database/prisma/manual-views.sql`)
   exposes only metadata (`occurredAt, provider, kind, coverageState, lastMessageDirection,
   messageCount, createdAt`), no event title (PII-safe by design). Event titles ARE durable and
   recallable: the Google Calendar connector windows title + description into `Chunk.rawText`
   (`packages/connections/src/connectors/calendar-connector.ts:308-318`), with `occurredAt` set to
   the event START time (so future events are stored correctly, `calendar-connector.ts:342`). Titles
   therefore live in `semantic_search` territory, not the structured views.

Repro caveat: local dev:stack currently has NO future calendar data. The mock fixtures
(`scripts/test/mock-fixtures/calendar.js`) seed past-only events, and `scripts/dev/ingest-calendar.ts`
defaults to a 30-day BACKWARD window. Proving the fix locally requires seeding future-dated events.

## 2. Goals and non-goals

**Goals**
- The query planner is COHESIVE: one prompt that teaches the model the DSL affordances and the live
  workspace state, shared verbatim by web `/query` and MCP `ask`.
- SELF-CORRECTING: on any tool-input/DSL validation failure, the REAL cause is fed back to the builder
  model for a bounded retry; if still unground-able, the user gets an honest, cause-aware answer (or a
  capability-gap answer), never the cryptic generic decline.
- PROVIDER-AGNOSTIC: no hardcoded provider names in the prompt; intent maps to `kind`, driven by the
  connector -> kind registry, so new providers work with zero prompt edits.
- CONNECTION-AWARE: the planner is injected with the workspace's live connected providers/kinds AND
  the total connectable catalog, so it grounds queries in what exists and can surface capability gaps
  with a direct setup link.
- The calendar repro returns titles + times in both surfaces.

**Non-goals (this pass)**
- No derived event-title column or migration on `q_episodes` (titles come from the recall layer via
  semantic_search). Considered and deferred: a PII-safe derived "title" is allowed by database.md
  section 2, but it adds synthesis + migration + governed-raw review that this pass does not need.
- No new connect UI: the capability-gap answer LINKS to the existing connections surface
  (`https://connai.dev/connections`), reusing the connect flow that landed in #157/#158.
- No change to the governed-raw posture or any durable write path.

## 3. The four pillars

### Pillar 1: Self-correcting DSL loop (surface the real cause)
- Expose `compileStructuredQuery`'s typed error to the router loop. The compiler's error strings are
  STATIC and non-PII (e.g. "filter field not in the allowlist for this source", "timeRange.from must
  be an ISO-date value", "orderBy key not in the allowlist for this source"); they do not interpolate
  model-supplied values, so they are safe to feed back to the builder and to inform a user-facing
  message. The prior "never surface compiled.error" stance (structured-query.ts:13-14) was
  conservative against echoing the offending model string; we preserve that intent by keeping the raw
  error OUT of compose output, the action ledger, and logs, while USING it in-loop.
- On a validation failure: feed the cause back to the DSL-builder model and let it rebuild, bounded to
  ~2 attempts (well within the existing step budget). Generalize the mechanism beyond `structured_query`
  to any tool-input validation rejection (the router already has `dispatchErrorFeedback` plumbing at
  `router.ts:485,543-544` to build on).
- If retries are exhausted and nothing grounds, return an honest, cause-aware decline (or the
  capability-gap answer from Pillar 3), never "I could not turn that into a supported query."

### Pillar 2: Provider-agnostic, registry-driven routing
- Remove ALL hardcoded provider rules from `CLASSIFIER_SYSTEM` (`router.ts:162-170`): both the
  `email -> GMAIL` and `meeting/calendar -> GOOGLE_CALENDAR` rules, and the "filter on provider, NOT on
  kind" instruction. Replace with kind-based mapping: a calendar/meeting question filters on
  `kind = CALENDAR_EVENT` (or `MEETING_TRANSCRIPT` where appropriate), an email question on
  `kind = EMAIL_THREAD`, etc.
- Source the intent -> kind mapping from the existing registry, not a new hardcoded table:
  `EPISODE_KIND_BY_READ_KIND` (`apps/api/src/application/services/ingest/brain-sinks.ts:53-71`) plus
  each connector's declared `reads` (`packages/connectors-core/src/types.ts`). `CALENDAR_EVENT` is fed
  by Google Calendar, Calendly, and Microsoft 365; the planner must not assume any single provider.
- Coverage: a test that a calendar/meeting question over a NON-Gmail, NON-GCal provider (e.g. M365 or
  Calendly producing `CALENDAR_EVENT`) routes and compiles correctly.

### Pillar 3: Connection-aware planning + capability gaps
- At classify time, inject TWO things into the planner prompt:
  1. The workspace's LIVE connected providers + the kinds they produce. Source: a cheap
     `ProviderConnection` fetch (`provider, status`) alongside the existing `loadFreshness` connection
     read (`router.ts:591`, `freshness.ts:74-136`). This is the same workspace-scoped, PII-safe shape
     `list_sources` exposes (`apps/api/src/routes/mcp/tools.ts:94-117`).
  2. The TOTAL connectable catalog (every connector/provider and the kind/capability each provides),
     derived from the connector registry. This lets the planner reason about capabilities the
     workspace does NOT yet have.
- Capability-gap behavior: map the question's required kind/capability against the live inventory. If
  the workspace lacks it (e.g. "what's my schedule today" with no calendar connector), answer honestly,
  name the capability, list the providers that would satisfy it (Google Calendar, Microsoft 365,
  Calendly), and include a direct setup link.
- Setup link: include `https://connai.dev/connections` in the planner/compose prompt so capability-gap
  answers can hand the user a direct URL. Source the base from config (a web-origin/app-base setting)
  defaulting to `https://connai.dev`, so the link is correct in dev/staging/prod rather than a
  hardcoded prod string.
- Route "what's connected / what can you see?" through this same cohesive path (reusing the
  `ProviderConnection` inventory), so the meta-question is answerable without a bespoke branch.

### Pillar 4: Titles + times via semantic_search
- The planner routes content-bearing listing questions ("what meetings/events...", "show me...") to
  `semantic_search` with a future date window. `semantic_search` already accepts `dateFrom`/`dateTo`
  and returns passages carrying `occurredAt` (`apps/api/src/application/services/query/tools/semantic-search.ts`),
  and for calendar episodes the raw passage text IS the event title + description (from `rawChunks`).
- Ensure the listing intent orders/presents by `occurredAt` within the window so the composed answer
  reads as a clean time-ordered list (titles + times), not a relevance jumble. `structured_query`
  remains the home for counts/metadata, not content listings.
- `q_episodes` stays metadata-only; no title column is added this pass.
- KNOWN LIMITATION / FOLLOW-UP (recorded, not closed this pass): `semantic_search` is relevance-ranked
  (RRF over dense + lexical), not an exhaustive, strictly time-ordered lister. So a busy window can
  surface a SUBSET of the in-window events (the end-to-end proof asserts >= 2 of 3, and the compose
  prompt asks for earliest-first ordering, but neither is a guarantee). A truly exhaustive "list every
  item in the window, earliest first" path would be a date-ordered scan over the window rather than
  top-K recall (a candidate future tool), and is the same recall-completeness theme as the deferred
  `eval-harness` semantic-recall items. The date-window FILTER itself is verified end-to-end
  (a 40-day-out event is excluded); the exhaustiveness/ordering guarantee is the open follow-up.

## 4. Proof data (required for in-app verification)
- Add future-dated calendar events to `scripts/test/mock-fixtures/calendar.js` (e.g. several at
  `isoFromNow(+1..+14)`) so dev:stack has real upcoming meetings to list.
- Add a forward window option to `scripts/dev/ingest-calendar.ts` (today .. +14d) so the dev ingest
  path can also produce upcoming events, faithful to the real connector flow.

## 5. Staging (for /specToProvenPR)
Each stage is planned, implemented, proven in the running app, and driven to zero review findings
before its PR opens.
- **S1: Provider-agnostic prompt + registry mapping.** Strip hardcoded providers; kind-based intent;
  registry-sourced kind mapping; non-Gmail/non-GCal coverage test.
- **S2: Connection-aware injection + capability-gap response.** Inject live inventory + total catalog;
  capability-gap answer with the `https://connai.dev/connections` link (config-sourced base); route
  "what's connected".
- **S3: Self-correcting compile-feedback loop.** Expose the typed cause; bounded feedback retry;
  cause-aware honest fallback; keep raw cause out of compose/ledger/logs.
- **S4: Content-listing routing + proof data.** Route content listings to semantic_search with a future
  date window; seed future calendar fixtures + forward ingest; prove the calendar repro end-to-end on
  both MCP `ask` and web `/query`.

(Stages may be reordered or merged by the implementation plan; S4 depends on S1 and the proof data.)

## 6. Acceptance criteria
- On dev:stack with future calendar events seeded, "What meetings or events do I have coming up on my
  calendar over the next two weeks?" returns a LIST of event titles + times via BOTH MCP `ask` and web
  `POST /query`.
- The same question on a workspace with NO calendar connected returns an honest capability-gap answer
  that names the connectable providers and includes the `.../connections` setup link, not a cryptic
  decline.
- A deliberately invalid DSL triggers a feedback retry (the real typed cause is fed back) and, if it
  cannot ground, yields a cause-aware message; the literal string "I could not turn that into a
  supported query." no longer reaches users.
- No hardcoded provider names remain in `CLASSIFIER_SYSTEM`; an email/meeting/calendar question filters
  by `kind`, with a test covering a non-Gmail/non-GCal provider path.
- The raw compiler error never appears in compose output, the action ledger, or logs (verified).

## 7. Key references
- Router + prompts: `apps/api/src/application/services/query/router.ts`
  (CLASSIFIER_SYSTEM 146-177, hardcoded rules 162-170, COMPOSE_SYSTEM 346-362, runPlan/dispatchError
  475-562 + 580-589, routeAndAnswer 565-684, loadFreshness call 591).
- Compile + decline: `.../query/tools/compile-structured-query.ts`,
  `.../query/tools/structured-query.ts:227-235`.
- Views: `packages/database/prisma/manual-views.sql:34-38` (q_episodes, metadata only).
- Calendar connector: `packages/connections/src/connectors/calendar-connector.ts`
  (occurredAt=start 342, rawChunks=title+desc 308-318).
- Connections model + registry: `packages/database/prisma/schema.prisma` (ProviderConnection,
  Connection, ExternalProvider, EpisodeKind); `apps/api/src/application/services/ingest/brain-sinks.ts:53-71`;
  `packages/connectors-core/src/types.ts`; `apps/api/src/routes/mcp/tools.ts:94-117` (list_sources).
- Recall: `.../query/tools/semantic-search.ts`.
- Proof data: `scripts/test/mock-fixtures/calendar.js`, `scripts/dev/ingest-calendar.ts`.
- Binding privacy rules: `.claude/rules/database.md` (sections 2, 4, 5, 7).
