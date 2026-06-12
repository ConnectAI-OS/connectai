# Query Usability Redirection: Maximal Ingestion, Broad Recall, Late Judgment

> **Status: PROPOSAL (options + staged plan). No code in this pass.**
> Origin: 2026-06-10 prod testing. A workspace query reported "4 connected sources: Calendly, Gmail, Google Calendar, Notion" and declined three questions with "I could not find an answer to that in your connected data." The founder felt the system is too restrictive in surfacing information. (An earlier draft of this doc assumed Slack was connected and undercounted; the founder corrected that Slack was NOT connected, so the 4-source list was correct and the Slack-decline was correct behavior with the wrong copy. This doc reflects the correction.)
> Founder direction captured in this doc: maximal ingestion, broad recall, late LLM relevance judgment, best-effort-with-caveats (almost never a silent decline when ANY related data exists), hybrid auto/user drill-down per provider. The faithfulness gate stays as the anti-fabrication floor.
> No em dashes (CLAUDE.md): commas, colons, periods, parentheses.

## 1. The incident and the reframe

The screenshot shows four exchanges. They have four different causes, and only one is "the system is too restrictive by design":

| Question | Cause | Layer | Verdict |
|---|---|---|---|
| (source list) "4 connected sources: Calendly, Gmail, Google Calendar, Notion" | Slack genuinely not connected | Connection / ingest | **Working as intended. No bug.** |
| "What meetings are coming up for AsterOps?" | Double provider filter AND'd to zero rows; also no future calendar events ingested | Retrieval bug + ingestion gap | **Bug + data gap.** |
| "What recent customer or product decisions came up in Slack?" | Correct to decline (Slack not connected), but rendered the generic scary string instead of "Slack isn't connected, connect it" | Copy + capability-gap detection | **Correct decline, wrong copy.** Not a posture problem. |
| "Summarize the latest Notion notes about AsterOps strategy or operations." | Pre-filter narrowing (dense floor / dedupe / provider filter) before the LLM judges relevance | Retrieval posture | **The one genuine "too restrictive" case.** |

**The reframe:** the founder's instinct ("too restrictive, maybe the wrong path") points at a real problem, but the dominant cause of *this* screenshot is **plumbing bugs and a copy collapse**, not over-conservative retrieval. With Slack correctly excluded, only ONE of the four exchanges (Notion) is actual over-restriction. The meetings question is a bug plus a data gap; the Slack question is a correct decline with unhelpful copy. So the screenshot is weaker evidence for the big architectural inversion than it first looked: **fix the leaks first (S0/S1), then re-measure how much over-restriction actually remains before committing to S2-S4.**

The redirection still relaxes constraints at two layers (ingestion + retrieval); the connection layer turned out to be reporting correctly:

1. **Ingestion layer** syncs narrow windows / curated containers (calendar backward-only, public-only sources, 14/30-day windows).
2. **Retrieval layer** filters hard up front (provider/date/dense-floor/dedupe), then declines before the LLM sees borderline data, and collapses every decline reason into one scary string.

## 2. Root causes (grounded, file:line)

### 2.1 Connection / ingest: NOT a bug here (Slack correctly excluded), but the decline copy is
- `loadConnectionContext()` (`apps/api/src/application/services/query/connection-context.ts:125-164`) correctly reported 4 sources; Slack was not connected. No undercount bug. The #193/#194 catalog-seed-gap guard already covers the latent risk of a connect that fails to create a brain Connection, and is not implicated in this incident.
- The residual issue is the **Slack question's copy and routing**. When a question names a provider that is not connected ("...in Slack?"), the right answer is an explicit capability-gap: "Slack isn't connected. Connect it to enable that." The API can produce that (`router.ts:684-690`), but two things prevent it surfacing: (a) the question likely routes to `semantic_search` across connected sources, finds nothing, and returns `no-grounding` rather than a capability-gap; (b) even when a capability-gap reason is emitted, the web map `apps/web/src/lib/declineText.ts:22-35` has no `capability-gap` case and renders the generic "I could not find an answer." Fix = capability-gap *detection* for named-but-unconnected providers + the web copy case (both in Stage 0).

### 2.2 Ingestion: narrow by default, every connector
- Loop-svc windows: `COLD_START_WINDOW_DAYS_DEFAULT=14` (`apps/loop-svc/src/sync/phases.ts:38`), `RECONCILE_WINDOW_DAYS_DEFAULT=30` (`:46`), backfill page ~10.
- Calendar is **backward-only**; incremental cursor deferred to M6 (`packages/connections/src/connectors/calendar-connector.ts:349`). "Upcoming meetings" has nothing to find.
- Slack defaults to `public_channel` only, `DEFAULT_PAGE_LIMIT=15`, 1 req/min non-Marketplace (`packages/connections/src/connectors/slack/transport.ts:26,71`).
- **All 17 connectors already emit `rawChunks`** (verified by grep, not assumed: gmail, calendar, slack, granola, notion, linear, github, jira, stripe, quickbooks-online, hubspot, intercom, zoom, attio, discord, calendly, microsoft-365, each via `windowRawText`). There are NO derived-only connectors. (An earlier draft of this doc claimed a derived-only list; that was an unverified research assumption, now corrected.) The residual gap is structural enforcement only: `LakeRecord.rawChunks` is typed OPTIONAL (`packages/connectors-core/src/types.ts:137-142`, a legacy "additive" carve-out) and the S5 conformance harness (`governed-raw-s5-connectors.integration.test.ts`) asserts rawChunks for only a subset (Calendar/Slack/Notion/Granola/Gmail), so conformance is by convention, not guaranteed. Pure-structured sources (Stripe, QuickBooks) emit curated raw (customer names, descriptions, memos) with exact amounts as coarse signals-only, ids as participantsHash, and receipt/PDF URLs as breadcrumb, never in `rawText`.

### 2.3 Retrieval / decline: filter-then-decline
- **Confirmed bug:** `apps/api/src/application/services/retrieval/hybrid-search.ts:213` pushes a SECOND, un-normalized `provider IN (...)` predicate alongside the normalized one at `:211`. AND'd together they form an impossible set whenever normalization changes a value -> **zero rows** for any provider-scoped query.
- Pre-filters that silently narrow to zero before compose: date `dateFrom/dateTo` (`hybrid-search.ts:215-219`), two-tier dense floor `DENSE_DISTANCE_CEILING=0.5` / `DENSE_RESCUE_DISTANCE=0.75` (`applyDenseRelevanceFloor`, `:312-316`), per-episode dedupe (`:337-343`). Substrate filter `embeddingSource='raw'` (`:280,303`) is the governed-raw contract and stays.
- Decline triggers in `router.ts` (`routeAndAnswer` `:1528-1689`): default no-grounding on empty citations (`:1611-1617`), capability-gap when a kind is not in `availableKinds` (`:657-690`), attribute-gap on `UNQUERYABLE_ATTRIBUTES` (`:904-984`), tool-error, and the faithfulness gate (`:538-548`, `:1659-1673`).
- **Copy collapse:** the API produces honest capability-gap copy ("Connect X to enable it", `router.ts:684-690`), but the WEB map `apps/web/src/lib/declineText.ts:22-35` has NO `capability-gap` case, so it falls through to the default "I could not find an answer to that in your connected data." Every failure mode renders the same scary string.

## 3. Pressure-test of the inversion (no hard blockers)

| Constraint | Verdict | Note |
|---|---|---|
| Governed-raw RLS (workspace scoping) | **Fine** | Tenancy predicate is an always-on shared predicate (`hybrid-search.ts:205`), structurally separate from the relevance predicates the inversion relaxes. No cross-tenant exposure. |
| Faithfulness gate separability | **Fine** | Gate validates cited `[ids]` against whatever `uniqueCitations` ended up being (`router.ts:1659-1673`). Widening the set widens the allow-set; it does not weaken the gate. Keep retrieval-side dedupe; widen `topK` instead so citation ids stay stable. |
| Token/cost of wider candidate set into compose | **Guardrail** | Compose input is `evidenceBlocks.join` (`router.ts:1621`), output capped at 768 tokens (`:1631`). Cap candidate count + per-passage truncation; meter compose input. Tunable, not a blocker. |
| Embedding/storage cost of unbounded ingestion | **Guardrail** | Founder accepts storage cost. Stage window expansion behind per-workspace/per-provider budgets + rate-limited backfill, not one unbounded flip. |
| Slack 1 req/min rate limit | **Guardrail** | "Ingest everything" is eventually-consistent for Slack. Caveat UX must distinguish "still backfilling" from "no data." |
| Best-effort-with-caveats vs honest-decline (CLAUDE.md) | **Guardrail (the values tension)** | Faithfulness gate keeps best-effort from fabricating, but a thinly-grounded answer can still *read* over-confident. Caveat must be load-bearing UI; a residual hard-decline must remain for genuine zero-evidence. See Decision D1. |

**Net:** zero hard blockers. RLS and the faithfulness gate are orthogonal to the inversion and survive it intact. Everything else is a guardrail or a knob. The only values call is the caveat-vs-decline boundary (D1).

## 4. What is bug vs what is architecture

- **(i) High-confidence bug fixes:** delete the double provider filter (`hybrid-search.ts:213`); add capability-gap *detection* for questions naming an unconnected provider + the `capability-gap` case in `declineText.ts` so "...in Slack?" returns "Slack isn't connected, connect it" instead of the generic string. These fix the meetings-query null-out and the misleading Slack copy *without any posture change*. (No Slack seed repair needed: Slack was correctly not connected.)
- **(ii) Ingestion maximization + prod backfill:** widen windows, calendar forward window, broaden Slack scope, backfill existing connections, and make `rawChunks` contractually required (non-optional type + golden harness for all 17 connectors) so no connector can regress to derived-only. Operational; improves recall regardless of the inversion. (The connector-rawChunks emission itself is already done: all 17 conform.)
- **(iii) The architectural inversion, realized as a broad-first multi-turn loop (see Section 8):** every query runs the bounded agent loop; the opening hop casts the widest net (any data that remotely matches), and confidence/relevance is judged LATE over accumulated evidence, not as an upfront gate. Relax pre-filters (dense floor, date, widen topK), move relevance judgment into the loop/compose, replace most no-grounding declines with best-effort-with-caveat, and express per-provider drill-down as loop hops. Keep `embeddingSource='raw'` and the faithfulness gate.

## 5. Staging (low-risk-first, each independently shippable)

Each stage names the app-proof it owes the `specToProvenPR` harness (proven in the running app, not just green tests).

### Stage 0: Bug-fix pair + decline-renderer convergence
Delete `hybrid-search.ts:213` (the double provider filter; note `normalizeSourceType` maps `CALENDAR -> GOOGLE_CALENDAR`, so :211 and :213 AND to empty and deterministically zero out calendar-scoped queries, which is the screenshot's "AsterOps meetings" decline). Add capability-gap detection for named-but-unconnected providers + the `capability-gap` case in `declineText.ts`.
- **Renderer convergence (design review):** the capability-gap copy must propagate to BOTH decline renderers. `AnswerView.tsx` is a MUI `Alert` with a per-reason action button; `QueryWorkbench.tsx:145-147` is a bare `<p>` with no action slot, so "connect it" would render as un-clickable dead text there. Converge the renderers (or give QueryWorkbench an action slot) and replace the brittle regex parse of the setup link in answer prose (`QueryWorkbench.tsx:167`) with a structured link.
- **Acceptance (vs screenshot):** any provider-scoped query returns nonzero rows when data exists; a question naming an unconnected provider ("...in Slack?") returns "Slack isn't connected, connect it" as a clickable action in BOTH renderers; the 4-source list stays correct (no Slack).
- **App-proof:** in the running app, run a `sourceTypes`-scoped query against a connected source and confirm rows return; ask a Slack question in a workspace without Slack and confirm the honest, clickable capability-gap copy on both surfaces.

### Stage 0.5: Observability + config (precondition for tuning)
Before any D1/D2 calibration, make the pipeline inspectable and tunable.
- **`narrowingTrace` (devex CRITICAL):** emit per-predicate candidate counts through retrieval so the router can distinguish "no data" from "wrongly filtered" (today five silent-narrowing causes collapse into one decline). This is the instrument D1/D2 tuning depends on.
- **Lift knobs to config (devex HIGH):** `DENSE_DISTANCE_CEILING`, `DENSE_RESCUE_DISTANCE`, `DENSE_RESCUE_TOPK` (`hybrid-search.ts:167-169`), `topK` (`:251`), and the new D1 floor are hardcoded module constants today. Lift all five to env/config with per-workspace override so a staged rollout and "loosen with evidence" do not require a code edit + redeploy each pass.
- **Reuse the existing calibration battery (devex HIGH):** the "post-S1 query battery" already exists at `apps/api/test/eval/golden-set.ts` (100+ frozen rows, 6 intent groups, positive/decline/cross_workspace flavors) + `eval-harness.integration.test.ts`. Do NOT rebuild it. Add the 4 screenshot questions as fixture rows so each stage's app-proof is reproducible by CI and other contributors (the specToProvenPR harness requires that; "vs screenshot" with workspace-specific AsterOps data is not independently reproducible).
- **Acceptance:** a zero-row query surfaces a narrowingTrace identifying which predicate emptied it; the five knobs are settable via config; the 4 screenshot questions exist as golden-set rows.
- **App-proof:** in-app, force a wrongly-filtered zero-row case and read the trace; flip a knob via config (no redeploy) and observe the candidate set change.

### Stage 1: Ingestion maximization + prod backfill (behind budgets) [D3: go broad now]
Expand windows/page sizes; broaden container scope; add a far calendar forward window (1yr+, including recurring); make `rawChunks` contractually required (flip `LakeRecord.rawChunks` non-optional + extend the golden harness to assert raw emission for all 17 connectors); rate-limited backfill; meter embedding spend; backfill existing connections under the wider windows.
- **Acceptance:** "what's coming up" returns forward calendar events; the golden harness asserts every one of the 17 connectors emits queryable rawChunks (regression guard against derived-only); backfilled connections show nonzero episode counts.
- **App-proof:** trigger a real in-app backfill; observe episodes appear and a forward-calendar query answers with citations; the extended harness goes green across all 17 connectors; confirm rate-limited sources backfill without erroring.

### Stage 2: Broad-first opening hop, faithfulness gate UNCHANGED [D2: moderate; Section 8]
Realizes the broad-first opening hop: force the loop for ALL queries (remove the oneshot path selection at `router.ts:1552-1562`) and relocate the provider/date narrowing OUT of the retrieval `WHERE` and INTO the loop's later judgment. Then re-tune `applyDenseRelevanceFloor` (`hybrid-search.ts:312-316`): raise (do not remove) the floor and widen `topK` into compose. `DENSE_RESCUE_TOPK` and the topK ceiling are the primary knobs (now config, per Stage 0.5); numbers calibrated against the existing golden set. Compose prompt unchanged this stage.
- **Bound the cap correctly (arch review):** `recall()` is a 3-layer cascade ending in `expandPassagesToParent` ("search small, answer big"), so compose input at `router.ts:1621` is `topK x parent-expanded episode body`, not `topK x chunk`, and the 768-token cap is OUTPUT-only. "Widen topK behind a cap" is therefore NOT bounded as written. The cap must be a post-expand evidence-byte budget on the joined evidence, not a topK count.
- **Acceptance:** queries that previously hit the silent dense-floor-to-zero now reach compose; post-expand evidence stays under the byte budget; faithfulness gate still rejects any uncited answer (regression-proof it explicitly, incl. the inverse case: evidence-set must equal the citation allow-set so a real-but-unlisted id can't trigger a FALSE decline).
- **App-proof:** a known borderline query that used to decline now reaches compose; the narrowingTrace + logs show the widened-but-budget-bounded set; the gate still fires on a deliberately-fabricated test.

### Stage 3: Late judgment + caveat UX (the inversion's heart) [D1: thin relevance floor]
**Gated on a small design spec + a CLAUDE.md trust-posture note before build (review consensus).** Do not start S3 until: (a) a terminal-states map (answer / caveated-answer / honest-decline / setup-decline) + the actual copy table for all reasons + a caveat-component sketch with a non-color trust signal and screen-reader association exist (design review: caveat is asserted "load-bearing" but specified nowhere, accessibility 1/5); and (b) a dated CLAUDE.md reconciliation of best-effort-with-caveats against the honest-decline trust claim (product review: this is a positioning change, handle it like the governed-raw flip was handled).
Extend `COMPOSE_SYSTEM` (`router.ts:480-497`) to best-effort-with-explicit-caveat. Replace the no-grounding decline (`router.ts:1611-1617`) with: **best-effort if the best-candidate relevance >= the thin floor, else honest decline** (D1; define the floor metric as the pre-rerank dense cosine `sim` already on `RetrievedPassage`, per arch review). Add a `caveat` field to `QueryAnswer` (no such field today). Keep the `connected.length===0` setup decline (`router.ts:1578`) as the one inviolable hard decline, and keep the faithfulness gate. Render the caveat as load-bearing UI; start the floor conservative and loosen against the golden set.
- **Acceptance (vs screenshot):** the Notion question (and other above-floor cases) return best-effort answers with a visible, accessible caveat; below-floor and zero-evidence cases get an honest decline (never the old generic string); faithfulness gate still green. Calibrate against the golden set, not just the 4 questions.
- **App-proof:** reproduce all 4 screenshot questions in-app (now golden-set rows); show the Notion-class question answers (caveated where partial), the Slack question gives the honest "not connected" copy, the source list stays correct, and the caveat is screen-reader legible. Headline demo.

> **Re-measure checkpoint (after S1):** run the golden set + the 4 new rows against the S0/S1 system before building S2-S4. The inversion stays committed (founder decision), but this checkpoint sizes the D1 floor and D2 width and tells us how much over-restriction actually remained once the bugs and data gaps were gone. If little remained, S2-S4 may shrink; that is calibration, not a veto.

### Stage 4: Hybrid auto/user drill-down per provider
Auto fan-out across connected providers; per-provider "search deeper" affordance when the broad pass is thin.
- **Acceptance:** a thin broad pass surfaces per-provider drill-down; user-triggered drill-down deepens a single provider and answers.
- **App-proof:** a thin-evidence query exposes the drill-down control in-app; invoking Slack-deep returns additional cited evidence.

## 6. Decisions (RESOLVED, founder, 2026-06-10)

- **D1: Trust boundary = THIN RELEVANCE FLOOR.** Best-effort-with-caveat above a low relevance threshold; honest decline below it. The faithfulness gate (no fabrication) stays the hard floor underneath. The caveat is load-bearing UI (not a footnote). The `connected.length===0` setup decline remains the one inviolable hard decline. Implication for S3: do not remove all no-grounding declines; replace them with "best-effort if best-candidate relevance >= floor, else honest decline." The floor value is calibrated against the post-S1 query battery (start conservative, loosen with evidence).
- **D2: Candidate width = MODERATE.** Raise (not remove) the dense floor; widen `topK` into compose with a hard cap + per-passage truncation to bound compose token cost. Exact numbers tuned against the post-S1 battery. (So `applyDenseRelevanceFloor` is re-tuned, not deleted; `DENSE_RESCUE_TOPK` and the topK ceiling become the main knobs.)
- **D3: Ingest scope = GO BROAD NOW.** S1 adds a far calendar forward window (1yr+, including recurring) and widens the sync windows/scope. The connector-rawChunks work is ALREADY DONE (all 17 emit raw, verified), so S1's connector task reduces to (a) making rawChunks contractually required (non-optional type + extend the golden harness to all 17) so no connector regresses to derived-only, and (b) backfilling existing connections under the wider windows. Accept the storage/embedding/re-sync cost; gate behind per-workspace/per-provider budgets and rate-limited backfill.

## 7. Recommendation

Ship **Stage 0 immediately** (pure bug fixes; stops the silent AND-to-zero and de-collapses the decline copy). Run **Stage 1** next to put real data and forward calendar events behind the connectors.

Then take **Stages 2-4: the inversion is committed** (founder decision 2026-06-10: surface more information to the user). The re-measure after S0/S1 is now a tuning input (it calibrates D2's candidate-set width and D1's floor), not a go/no-go gate. Resolve D1 before S3 (a values call, not an engineering one).

**Review status (/autoplan, 2026-06-10):** five lenses reviewed this plan (consolidated at `~/.agentic-workflow/joi-fairshare-cobrain-os/plans/query-usability-redirection/consolidated-review.md`). All cleared Stage 0; the code-verifiable claims (double-filter bug, tenancy orthogonality, faithfulness-gate separability) checked out against the tree. Adopted: S0 decline-renderer convergence (design), Stage 0.5 observability + config and golden-set reuse (devex), the S2 evidence-byte-budget correction and D1 floor-metric definition (arch), and the S3 design-spec + CLAUDE.md gate (design + product). **Consciously deferred (founder, 2026-06-10):** the security de-risking. Note the security review's framing was partly mooted by the connector finding: Stripe/QuickBooks are NOT being "converted" (they already emit curated raw with amounts/ids/receipt-URLs excluded by design), so the secret/amount-egress concern is narrower than stated. The residual real items remain pre-GA blockers, deferred by explicit decision, not oversight: free-text PII in raw across all sources reaching the compose model (which egresses to the Anthropic API in prod) and logs, plus the widened prompt-injection surface as the loop feeds more raw to compose. See `security-review.md` and `database.md` section 7.

### Critical files
- `apps/api/src/application/services/retrieval/hybrid-search.ts`
- `apps/api/src/application/services/query/router.ts`
- `apps/web/src/lib/declineText.ts`
- `apps/api/src/application/services/connections/ensure-brain-connection.ts`
- `apps/loop-svc/src/sync/phases.ts`
- `packages/connections/src/connectors/calendar-connector.ts`, `slack/transport.ts`
- `packages/connectors-core/src/types.ts` (flip `rawChunks` non-optional)
- `apps/api/test/eval/golden-set.ts`, `apps/api/test/retrieval/governed-raw-s5-connectors.integration.test.ts`

## 8. Target architecture: broad-first multi-turn loop (founder north star, 2026-06-10)

> The query system should work like ChatGPT for Business + prism-coder: explore first, judge second, answer with calibrated confidence. Every query is a multi-turn agent loop, never a single filtered lookup.

**The shape.** Every query runs the bounded multi-turn loop. The loop's OPENING hop casts the widest net: retrieve any data in the workspace that REMOTELY matches (broad recall, raised-not-gating floor, all connected kinds, no provider/date pre-narrowing). Only AFTER gathering does the loop assess confidence and relevance over the accumulated evidence, drill down per provider where promising, and compose a best-effort answer with the D1 caveat (or honestly decline below the thin floor). Confidence is a LATE judgment over what was found, never an upfront gate that pre-empts retrieval.

**What already exists.** Loop mode is built and is the default since S5b (`runLoopExecution`, `router.ts:1336-1493`): bounded steps, per-step capability scans, no-progress valve, terminal referent fallback. So "multi-turn" is not net-new machinery; it is making the loop universal and changing its opening move.

**What changes (this reframes S2-S4 as one architecture, not three features):**
1. **Force the loop for ALL queries.** Remove the oneshot path selection (`router.ts:1552-1562`); oneshot collapses to an at-most-1-hop degenerate loop. No query skips the multi-turn path.
2. **Broad-first opening hop (= S2).** Hop 1 is maximal-recall retrieval ("remotely matches"): widened topK, raised-not-gating dense floor (D2), all connected kinds, no provider/date pre-filter. The narrowing predicates that live in retrieval today move OUT of the SQL `WHERE` and INTO the loop's later judgment.
3. **Late confidence judgment (= S3).** After accumulation, the loop assesses relevance against the D1 thin floor applied to the BEST accumulated candidate (the pre-rerank dense cosine `sim`), then composes best-effort-with-caveat or declines below floor. The faithfulness gate and the `connected==0` hard decline are unchanged.
4. **Per-provider drill-down as loop hops (= S4).** When the broad pass is thin or a provider looks promising, a subsequent hop deepens that provider. The hybrid auto/user drill-down is just loop steps.

**Scope clarifications (founder-confirmed, 2026-06-10):**
- **"Remotely matches" is bounded, not "everything."** The opening hop is lexical FTS + a raised-not-removed dense floor across all connected kinds, with NO provider/date/kind pre-filter. That surfaces anything plausibly related without returning the entire workspace. The real filtering is the LATE confidence judgment, not the retrieval `WHERE`.
- **Forcing the loop does NOT force a retrieval sweep on every query.** Meta and trivial intents (`list_connections`, "what can you do", capability-gap shortcuts) still short-circuit: the loop runs but those hops resolve immediately without a broad pull. "Force the loop" means no query skips the multi-turn path; it does not mean every query does a wide retrieval.

**Guardrails that make this safe (carried from Sections 3, 6, and the reviews):** the post-expand evidence-byte budget (Stage 2) bounds how much the wider net costs compose; the `narrowingTrace` (Stage 0.5) makes each hop's candidate counts inspectable; the faithfulness gate keeps best-effort honest; the thin floor keeps a real decline for genuinely-empty results. The loop's existing no-progress valve and step cap bound wall-clock and token spend so "broad first" does not mean "unbounded."

## 9. Connector raw-emission conformance (which connectors need updating)

**Bottom line: ZERO connectors need updating to emit raw. All 17 already emit governed `rawChunks` via `windowRawText` (verified by grep, 2026-06-10).** The only work is structural enforcement so the guarantee is in the type system and harness, not just in convention.

| # | Connector | Emits `rawChunks` today | Raw text windowed | Emission update needed |
|---|---|---|---|---|
| 1 | gmail | YES (`gmail-connector.ts:330`) | message bodies | none |
| 2 | calendar (Google) | YES (`calendar-connector.ts:318`) | event title + description | none |
| 3 | slack | YES (`slack-connector.ts:146`) | joined thread message bodies | none |
| 4 | granola | YES (`granola-connector.ts:118`) | diarized transcript + summary | none |
| 5 | notion | YES (`notion-connector.ts:150`) | page block text | none |
| 6 | linear | YES (`linear-connector.ts:170`) | issue title + description + comments | none |
| 7 | github | YES (`github-connector.ts:152`) | issue/PR title + body + comments | none |
| 8 | jira | YES (`jira-connector.ts:167`) | issue description + comments | none |
| 9 | stripe | YES (`stripe-connector.ts:185`) | customer name/email, descriptions, metadata (amounts/ids/URLs excluded by design) | none |
| 10 | quickbooks-online | YES (`quickbooks-online-connector.ts:190`) | doc number + address lines + memo (amounts signals-only) | none |
| 11 | hubspot | YES (`hubspot-connector.ts:167`) | deal notes/descriptions | none |
| 12 | intercom | YES (`intercom-connector.ts:144`) | conversation subject + message bodies | none |
| 13 | zoom | YES (`zoom-connector.ts:106`) | meeting transcript | none |
| 14 | attio | YES (`attio-connector.ts:147`) | CRM record notes/descriptions | none |
| 15 | discord | YES (`discord-connector.ts:116`) | joined thread message bodies | none |
| 16 | calendly | YES (`calendly-connector.ts:365`) | event name + invitee info (join_url excluded) | none |
| 17 | microsoft-365 | YES (`microsoft-365-connector.ts:132`) | message subjects + bodies | none |

**Structural enforcement work (the actual S1 connector task, applies once across all 17):**
1. Flip `LakeRecord.rawChunks` from optional to required in `packages/connectors-core/src/types.ts:137-142` (drops the legacy "synthesize-and-discard" carve-out), so a connector that omits raw fails to type-check.
2. Extend the conformance harness `apps/api/test/retrieval/governed-raw-s5-connectors.integration.test.ts` (today asserts raw emission for Calendar/Slack/Notion/Granola/Gmail) to assert a planted raw-only token round-trips to retrieval for ALL 17 connectors, so no future connector can regress to derived-only.

This is the rule from the founder ("no derived-only connectors; every connector emits raw we can query against") moved from convention to a compile-time + test-time guarantee.
