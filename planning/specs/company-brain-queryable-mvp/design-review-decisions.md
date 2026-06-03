# MVP-0 Design Review: Decisions Required

_Consolidated from the full-stack design review on 2026-06-01 (6 cluster agents x 4 lenses, cross-validated by archReview / productReview / cso, plus a sequential ENGINEERING_ROADMAP ED-by-ED walkthrough)._
_**All 36 decisions resolved 2026-06-01 (founder), via the resolution interview. See the resolution log and the follow-on propagation list at the bottom.**_

> This doc lists only the items that needed a **decision**. The six mechanical fixes already applied to the working tree (GTM MVP-0/MVP-1 label, TASK-12 REQ-E4 trace, TASK-18 TASK-4 dependency + key-moment ref, AC ordering) are not relisted here.
>
> **Priority key:** P0 = blocks a coherent build · P1 = load-bearing gap · P2 = should fix, not blocking.

---

## Theme A: Strategic scope (the cascade)

### D-A1: Does MVP-0 include one visible thread of learning? `[P0]`
The entire pitch is the self-improving loop, but MVP-0 deferred all edit-driven learning to MVP-1, so the first release could read as "grounded RAG + two buttons."
**RESOLUTION: Pull one thread forward.** Capture one edit on the action slice and visibly incorporate it into the next draft of the same type. The `status` column already ships to make this migration-free. The owner-confirmed policy fact (D-E1) is the concrete cheapest learning capture.

### D-A2: Proffered-insight catalog scope `[P0]`
Six reasoning-heavy insight types were framed as a "minimal cron pass."
**RESOLUTION: Cut to 1-2 deterministic cards** (unanswered email = inbound thread, no reply > N hours; quiet thread = no activity > N days). Defer commitment-mining, recurrence clustering, drift detection to MVP-1. Pull-query is the headline.

### D-A3: Action slice shape `[P1]`
**RESOLUTION: Keep both actions** (Gmail send + Calendar create/update), approval-gated and ledgered.

### D-A4: Hash-chained action ledger `[P1]`
Roadmap/pivot/plan defer the hash chain; SR-9/ERD/TASK-4 ship it.
**RESOLUTION: Keep the hash chain in MVP-0.** Reconcile PRODUCT_ROADMAP v0.1, PIVOT 2.7, and plan.md to state the hash chain ships now (resolves the contradiction toward shipping it).

### D-A5: Connector tiering `[P1]`
**RESOLUTION: Keep all four connectors (Gmail, Calendar, Slack, Granola) as the MVP-0 build.** Reconcile GTM to name Calendar as the action-proof source alongside the Gmail/Slack/Granola ingestion set.

### D-A6: Monetization signal `[P1]`
**RESOLUTION: Add one pay-intent success criterion** to MVP-0 (a beta founder commits to a paid pilot, or a structured "would you pay" read).

### D-A7: Activation promise `[P1]`
**RESOLUTION: Separate the two timelines** in product.md and the GTM headline: "first grounded answer in minutes" (recent-window, single-source) vs "it gets my business" (cross-source + temporal, after first backfill). Make the coverage indicator promise-shaped.

### D-A8: GTM copy alignment `[P1]`
**RESOLUTION: Claim the limited learning thread.** GTM may show the one edit-shifts-next-draft thread MVP-0 now ships, but not the general loop. Split Stage-1 into MVP-0 (connect/query/approve + one learning thread) vs MVP-1 (general loop).

---

## Theme B: Data model

### D-B1: Entity-relation edge table `[P1]`
**RESOLUTION: Add an `EntityRelation` edge table** (subject FK, predicate, object FK, valid-time, episode provenance) per ED-9. Delivers the multi-hop traversal ADR-2/ED-21 promise; validates the §11 graph-DB trigger (D-F4).

### D-B2: Supersession key + out-of-order backfill `[P0]`
**RESOLUTION: Add columns + interval-splitting.** Add `subjectEntityId` + `predicate` (+ optional object) so `factKey` is deterministic, AND specify supersession by valid-time interval-splitting (a backfilled older fact inserts between intervals, never blindly closes the current row), with a constraint/test: at most one open interval per key. Design before TASK-4/TASK-6.

### D-B3: Bi-temporal columns on entities and procedures `[P2]`
**RESOLUTION: Add transaction-time columns.** Make `DerivedEntity` and `ProceduralRecord` genuinely bi-temporal (`ingestedAt`/`expiredAt`) so transaction-time reflection ("what did ConnectAI believe last month") works for entities and procedures, not just facts.

### D-B4: Procedural-record currency `[P2]`
**RESOLUTION: `isCurrent` authoritative + partial unique index.** Keep `isCurrent`, drop the redundant `supersededAt` currency source, add partial unique index `(workspaceId, procedureKey) WHERE isCurrent` for the exactly-one `lookup_policy` guarantee.

### D-B5: Entity-merge / alias model `[P1]`
**RESOLUTION: Add an alias / `mergedIntoEntityKey` redirect** so merges are representable and `derivedEntityId`/`factKey` references re-resolve rather than orphaning.

### D-B6: Entity-resolution embedding storage `[P2]`
**RESOLUTION: Persist it.** Model the ~1024-dim resolution embedding (column on DerivedEntity or side table) so re-resolution and incremental merges don't recompute.

---

## Theme C: Retrieval and eval

### D-C1: Typed-tool vocabulary `[P1]`
**RESOLUTION: retrieval-tools-and-eval.md is canonical.** Propagate `semantic_search` / `find_stale{COLD_LEAD}` / `get_entity_history` to ED-18/21/25, ADR-4, and the insights intent map. `query_sources` folds into `semantic_search`.

### D-C2: Intents with no tool `[P1]`
Cross-source synthesis is already covered by `semantic_search` + the answer-generation compose step (runs over derived facts, never the source systems). The open part was the two aggregation tools.
**RESOLUTION: Defer both aggregation tools to MVP-1.** `find_recurring_topic` (cluster + count distinct counterparties) and `find_conflicts` (drift) become scheduled-pass-only / MVP-1, not pull-discoverable at MVP-0. Downgrade Insights 5/6's pull claim accordingly.

### D-C3: Faithfulness gate `[P1]`
**RESOLUTION: Add a deterministic gate** (no judge): assert mandated decline cases decline, and every load-bearing claim carries >=1 citation id from the tool result set. Gate that; keep RAGAS faithfulness tracked.

### D-C4: Intent-routing golden set `[P1]`
**RESOLUTION: Commit a seed set + absolute bar.** ~100+ hand-authored rows (>=5 paraphrases x 6 groups x positive/decline/cross-workspace) before launch; bar = zero misroutes on the seed, not a drifting percentage.

### D-C5: Minor retrieval consistency fixes `[P2]`
**RESOLUTION: Apply both** (accepted). Add the `status=open` predicate to `find_stale{COLD_LEAD}` per ED-21; add an `as_of`-before-coverage decline case to the golden eval (matching Group D).

---

## Theme D: Ingestion and cold-start

### D-D1: Cold-start two-phase ingest task `[P0]`
**RESOLUTION: Split TASK-5, progressive.** Two-phase ingest: synthesize a bounded window, serve the first answer against the first synthesized slice (progressive, decoupled from window size), async full backfill, surface freshness AND coverage. Wire to ADR-7/TR-8/AC-1.

### D-D2: Concrete window N and cadence `[P1]`
**RESOLUTION: Commit 30-day window / 15-min poll / daily reconcile** as the shipped defaults, explicitly marked revisable pre-launch.

### D-D3: Raw-ephemeral grounding contract `[P0]`
**RESOLUTION: Model a dead-breadcrumb state.** Surface "derived, source no longer available" when a re-fetch 404s/changes/throttles; citations degrade to the durable derived statement on failure (no additional verbatim snapshot retained beyond the existing derived text).

### D-D4: Provider rate-budget and priority `[P1]`
**RESOLUTION: Define a budget + priority model.** Explicit priority (interactive citation re-fetch > scheduled poll > backfill drip) and a worst-case mailbox sizing.

### D-D5: Synthesis over-build cut `[P1]`
**RESOLUTION: Cut only the ML resolution stage** (rules-to-LLM; no CRM source justifies the ML middle stage; matches INGESTION). **Keep** the ED-7 per-episode self-check as default and **keep** ED-11 cluster summaries in MVP-0 → reconcile ENGINEERING_ROADMAP §10 to place cluster summaries in MVP-0 (not v1.0).

### D-D6: Granola speaker resolution `[P2]`
**RESOLUTION: Use the meeting's Calendar attendee list** as the deterministic key for diarized speakers; ambiguous matches stay separate.

---

## Theme E: Security

### D-E1: Policy-poisoning inversion `[P0]`
**RESOLUTION: Fix the control.** `lookup_policy` filters on `status=APPROVED`; procedural/policy kinds default to `PROPOSED` and require owner confirmation. This is also the D-A1 learning-capture surface.

### D-E2: Security requirements without tasks `[P0]`
**RESOLUTION: Task all of them now.** Add MVP-0 tasks + ACs for SR-4 (untrusted-content + server-side gate test), SR-5 (policy-confirm), SR-7 (SSRF), SR-8 (vendor DPAs/no-retention egress map), SR-9 (ledger integrity verification), plus encryption-at-rest for the derived zone and a runtime cross-tenant anomaly alert. Add AC: "an injected instruction in ingested content never drives an unapproved action."

### D-E3: SSRF on live breadcrumb re-fetch `[P1]`
**RESOLUTION: Re-scope SR-7 to the MVP-0 re-fetch path** (accepted). Add an egress-filter task: allowlist provider hosts, denylist private ranges + metadata endpoints, on any outbound fetch from a breadcrumb.

### D-E4: Single-user-per-workspace `[P1]`
**RESOLUTION: Fail-closed invariant.** A workspace with >1 active user refuses retrieval until source-ACL-aware retrieval ships. Add a task + AC asserting a 2nd user blocks query.

### D-E5: Tenant-derivable arguments `[P1]`
**RESOLUTION: Extend SR-1/TR-1 to all tenant-derivable args** (accepted). Server-side validate `connectionId`/`entityId`/`accountId` belong to the runtime-bound `workspaceId`; extend the AC-3 regression suite to the action path.

### D-E6: Per-primitive tenancy tests `[P1]`
**RESOLUTION: Direct tenancy test for each primitive** (accepted): edge-CTE, bi-temporal-chain, procedural-current-version, each seeded with a cross-tenant near-match so the zero-result assertion is non-vacuous.

### D-E7: Security-doc source of truth `[P2]`
**RESOLUTION: In-repo security-review.md is canonical** (accepted); mark the external threat-model copy generated-from; reconcile the two dropped findings (encryption-at-rest, runtime anomaly alerting) into SRs + tasks.

---

## Theme F: Documentation hygiene

### D-F1: ENGINEERING_ROADMAP §12 stale privacy posture `[P2]`
**RESOLUTION: Mark it resolved** (accepted) and point to engineering.md Q-4 (derived-durable, founder 2026-05-29).

### D-F2: Binding privacy rule file `.claude/rules/database.md` `[P2]`
**RESOLUTION: Create the file** with the enumerated forbidden-field list, so the referenced binding privacy constraint is readable.

### D-F3: PRODUCT_SPEC buyer illustration `[P2]`
**RESOLUTION: Re-skin the examples to a founder scenario** (cross-source query result, drafted reply to an investor/customer thread) to match the named MVP-0 buyer.

### D-F4: ENGINEERING_ROADMAP §11 graph-DB trigger `[P2]`
**RESOLUTION: Valid as-is.** D-B1 adds the edge table, so the trigger ("add a graph DB when recursive CTEs over the edge tables get slow") now has edge tables to reference. No change needed.

---

## Resolution log

| ID | Priority | Decision | Resolution |
|----|----------|----------|------------|
| D-A1 | P0 | Visible learning in MVP-0 | Pull one thread forward |
| D-A2 | P0 | Proffered-insight catalog scope | Cut to 1-2 deterministic cards |
| D-A3 | P1 | Action slice shape | Keep both actions |
| D-A4 | P1 | Hash-chained ledger | Keep hash chain; reconcile roadmap/pivot/plan |
| D-A5 | P1 | Connector tiering | Keep all four; GTM names Calendar |
| D-A6 | P1 | Monetization signal | Add a pay-intent criterion |
| D-A7 | P1 | Two-timeline promise | Separate the two timelines |
| D-A8 | P1 | GTM copy alignment | Claim the limited learning thread |
| D-B1 | P1 | Entity-relation edge table | Add EntityRelation edge table |
| D-B2 | P0 | Supersession key + ordering | Add columns + interval-splitting |
| D-B3 | P2 | Bi-temporal on entities/procedures | Add transaction-time columns |
| D-B4 | P2 | Procedural currency | isCurrent + partial unique index |
| D-B5 | P1 | Entity-merge model | Add alias / mergedInto redirect |
| D-B6 | P2 | Resolution embedding storage | Persist it |
| D-C1 | P1 | Tool vocabulary | retrieval-tools-and-eval canonical |
| D-C2 | P1 | Intents with no tool | Defer both aggregation tools to MVP-1 |
| D-C3 | P1 | Faithfulness gate | Add deterministic gate |
| D-C4 | P1 | Intent-routing golden set | Commit seed set + absolute bar |
| D-C5 | P2 | Minor retrieval fixes | Apply both |
| D-D1 | P0 | Cold-start two-phase task | Split TASK-5, progressive |
| D-D2 | P1 | Window N + cadence defaults | 30d window / 15min poll / daily reconcile |
| D-D3 | P0 | Raw-ephemeral grounding contract | Model dead-breadcrumb state |
| D-D4 | P1 | Rate-budget + priority | Define budget + priority |
| D-D5 | P1 | Synthesis over-build cut | Cut ML stage only; keep self-check + cluster summaries (reconcile §10) |
| D-D6 | P2 | Granola speaker resolution | Calendar attendee key |
| D-E1 | P0 | Policy-poisoning inversion | Fix the control |
| D-E2 | P0 | Security requirements without tasks | Task all of them now |
| D-E3 | P1 | SSRF on re-fetch | Re-scope SR-7 to MVP-0 |
| D-E4 | P1 | Single-user invariant | Fail-closed invariant |
| D-E5 | P1 | Tenant-derivable args | Extend to all tenant-derivable args |
| D-E6 | P1 | Per-primitive tenancy tests | One per primitive, seeded near-match |
| D-E7 | P2 | Security-doc source of truth | In-repo canonical |
| D-F1 | P2 | §12 stale privacy posture | Mark resolved, point to Q-4 |
| D-F2 | P2 | Missing .claude/rules/database.md | Create the file |
| D-F3 | P2 | PRODUCT_SPEC buyer | Re-skin to founder scenario |
| D-F4 | P2 | §11 graph-DB trigger | Valid as-is (edge table added) |

---

## Follow-on propagation edits

The resolutions above imply the following edits across the planning docs. **APPLIED to the working tree on 2026-06-01 (propagation pass). The list below records what was changed.**

**ERD.md**
- Add `EntityRelation` edge table (D-B1).
- Add `subjectEntityId`/`predicate`(+object) to BrainFact; document interval-splitting supersession + one-open-interval constraint (D-B2).
- Add `ingestedAt`/`expiredAt` to DerivedEntity and ProceduralRecord (D-B3).
- ProceduralRecord: drop `supersededAt` currency, add partial unique index on `isCurrent` (D-B4).
- Add alias / `mergedIntoEntityKey` redirect (D-B5).
- Add resolution-embedding storage (D-B6).
- BrainFact/ProceduralRecord `status`: policy/procedural kinds default `PROPOSED`; `lookup_policy` filters `APPROVED` (D-E1).
- Add encryption-at-rest note for the derived zone (D-E2).

**engineering.md**
- Tool-name canonicalization in ADR-4 (D-C1).
- Add the deterministic faithfulness gate + the golden-seed-set commitment to Q-2 (D-C3, D-C4).
- ADR-5/ADR-7: commit 30d/15min/daily defaults (D-D2); progressive first-slice cold-start (D-D1).
- ADR-3 / SR-5 reconcile: policy default PROPOSED (D-E1).
- SR-1/TR-1 extend to all tenant-derivable args (D-E5); SR-7 re-scope to MVP-0 re-fetch (D-E3); SR-3 fail-closed (D-E4); add encryption-at-rest + runtime anomaly SRs (D-E2).
- Note: action slice keeps both actions + hash chain (D-A3, D-A4).

**ENGINEERING_ROADMAP.md**
- ED-18/21/25 tool names (D-C1).
- ED-8 cut ML stage; ED-11 cluster summaries move into MVP-0 in §10 (D-D5).
- §12 mark privacy posture resolved (D-F1).
- §11 trigger unchanged (D-F4).

**TASKS.md**
- Split TASK-5 into two-phase progressive cold-start (D-D1).
- Add tasks: SR-4, SR-5, SR-7, SR-8, SR-9, encryption-at-rest, runtime anomaly alert, single-user fail-closed gate, per-primitive tenancy tests, the one learning-thread capture (D-A1, D-E2, D-E3, D-E4, D-E6).
- Defer find_recurring_topic / find_conflicts (D-C2).

**product.md**
- Cut proffered catalog to 1-2 deterministic cards (D-A2).
- Add a pay-intent success criterion (D-A6).
- Split the activation promise into two timelines (D-A7).
- Add the one learning-thread AC (D-A1).

**insights-and-queries.md**
- Downgrade Insights 5/6 to scheduled-pass-only / MVP-1; keep cross-source synthesis as pull (D-C2).
- find_stale COLD_LEAD adds status=open; add as_of coverage-decline case (D-C5).

**GO_TO_MARKET.md**
- Name Calendar in the ingestion set (D-A5).
- Split Stage-1 into MVP-0 (incl. one learning thread) vs MVP-1; align the activation-event/demo copy (D-A8).

**PRODUCT_ROADMAP.md / SELF_IMPROVING_COMPANY_PIVOT.md / plan.md**
- State the action-ledger hash chain ships in MVP-0 (D-A4).

**PRODUCT_SPEC.md**
- Re-skin card/guardrail examples to a founder scenario (D-F3).

**security-review.md**
- Declare canonical; reconcile encryption-at-rest + runtime anomaly findings (D-E7).

**.claude/rules/database.md (new)**
- Create with the enumerated forbidden-field list (D-F2).
