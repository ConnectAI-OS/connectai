# Brain Recall v2: Validate-First, Locate-and-Refetch (NOT durable-raw)

> SUPERSEDED: v2 (locate-and-refetch, no durable raw) was superseded by v3 (governed-raw, founder decision 2026-06-05, see `REFACTOR_PLAN_v3.md`). Retained for history; do not implement from this doc.
> Status: v2, rewritten from the /autoplan teardown of v1. No em dashes (CLAUDE.md).
> v1 proposed durably storing raw and rebuilding the brain. Six review lenses converged:
> wrong solution, demotes the moat, mostly already built, and a cheaper/safer middle path
> the founder already ratified was ignored. v2 keeps the moat, validates before deciding,
> and closes the recall gap WITHOUT becoming a PII custodian.

## 1. The problem, stated precisely

Not "we cannot answer questions from raw" (too broad) but: **the derived layer can only
answer what synthesis chose to extract, so the rare long-tail query the synthesizer dropped
declines.** Two things are unknown and must be measured before any architecture changes:

- **Is the gap real for the ICP?** The motivating example ("what did my dad think of his
  gift") is a personal-memory query. The owner-operator's actual jobs (overdue invoice, cold
  lead, unanswered email) are STRUCTURAL and already answered by detectors over Episode
  metadata. We do not yet know how often a real business query needs raw that the derived
  layer missed.
- **Does any raw-augmented path actually beat the derived path** on those queries?

We do not reverse a binding, dated posture decision on a demo query. We measure first.

## 2. The reframe (what changed from v1)

| v1 (rejected) | v2 |
|---|---|
| Durably store raw + embeddings-over-raw | Store NO durable raw by default |
| Governed-raw is the platform default | Governed-raw is an OPT-IN per-tenant tier (as the pivot originally scoped) |
| Rewrite database.md to reverse the posture | Posture mostly INTACT; minimal, scoped relaxation only if measurement justifies it |
| Demote the derived brain to a cache | Derived brain + learning loop STAY the source of truth; recall is a query-time augmentation |
| Rebuild ingest/retrieval/schema | EXTEND the existing hybrid-search + router; add a recall tool |
| Encryption/KMS/retention/DPA machinery | Largely unnecessary (no durable raw) |
| "Cheaper ingest" (a cost shift) | Cheaper because it stores nothing new and reuses the source as the index |

## 3. The mechanism: LOCATE then LIVE RE-FETCH then synthesize ephemerally

The founder already wrote this down (PIVOT.md 110/275/279): keep derived-durable +
breadcrumbs, and re-fetch the live original when an agent genuinely needs it. v2 makes that a
real query path:

1. **LOCATE** the relevant source(s) for the question. Ladder of strategies, cheapest first:
   - **(L0) Provider-native search.** Translate the question into the source system's own
     search (Gmail `q=`, Slack search, etc.), fetch the top matching threads LIVE. The
     provider IS the index. Zero durable index, zero posture change, "systems stay the
     systems of record" preserved exactly.
   - **(L1) Vectors-to-locate.** For providers without good search or for cross-provider
     semantic locate: embed raw chunks at ingest, store ONLY the vector + breadcrumb (no raw
     text). This is a MINIMAL, scoped relaxation of "no embeddings over raw" (the vector is a
     known, documented inversion surface; the raw body itself is still never durable). Adopt
     only if L0 measurably under-covers.
2. **LIVE RE-FETCH** the raw content for the located breadcrumbs at query time (the existing
   best-effort re-fetch, made real). Held in process memory for the request only.
3. **SYNTHESIZE EPHEMERALLY** the answer from the freshly-fetched raw + the durable derived
   evidence, with citations. Discard the raw. Honest-decline + dead-breadcrumb handling
   (already in router.ts and database.md section 6) cover throttle/deleted-source.

This closes the "dad's gift" gap (the breadcrumb points at the email; re-fetch reads it) with
no durable raw, no encryption subsystem, no compliance custody, no breach blast-radius
expansion, and no moat demotion.

## 4. Preserve the moat (explicit)

- The derived brain (BrainFact, Summary, DerivedEntity, ProceduralRecord) and the
  learning-from-edits loop STAY the source of truth and the differentiator.
- Recall-by-refetch is an ADDITIVE query tool (`deep_recall`), invoked only when the derived
  layer declines. The loop, approval, ledger, and learning are untouched.
- Run the EXISTING loop in front of 5-10 real owner-operators in parallel (the validated-pain
  test the whole company is premised on). Recall work is funded only if real query logs show a
  material long-tail miss the L0/L1 ladder must cover.

## 5. Phasing (extend, gate the one-way doors on evidence)

- **P-1 VALIDATE (days, throwaway).** (a) Enumerate the real ICP query distribution. (b)
  Spike L0: add a `deep_recall` path that, on a derived-layer decline, runs a Gmail search +
  live-fetches the top threads + synthesizes. Measure recall lift vs the current derived path
  on a realistic BUSINESS query set (plus the "dad's gift" control). GATE: if L0 closes the
  gap, stop here. If it under-covers, justify L1 with the miss data.
- **P0 (only if P-1 justifies it) Productionize `deep_recall`.** Rate-limit-aware live fetch,
  result caching within a request, latency budget, the streaming/loading UX states.
- **P1 (only if L0 under-covers) Vectors-to-locate.** Embed raw chunks at ingest, store vector
  + breadcrumb (no raw text). Minimal `database.md` amendment scoped to "embeddings-to-locate
  over raw are permitted; raw bodies remain non-durable." Document the inversion residual.
- **Governed-raw (opt-in tier, separate track).** A per-tenant "total recall" upsell for
  customers who explicitly want durable raw and accept custody, with the full
  encryption/retention/DPA package. NOT the default. Only built when a customer asks.
- **NOT NOW:** schema rebuild, knowledge-graph-augmented retrieval, MCP exposure. Defer until
  a user need manifests.

## 6. Reconcile with in-flight work
- `agent-data-access` (7 worktrees) stays on derived-durable; `deep_recall` is a new query
  TOOL alongside its DSL-over-RLS-views layer, not a posture flip. No rebase needed.
- Connector contract (`LakeRecord` forbids raw) is UNCHANGED: raw is fetched LIVE at query
  time by the recall tool, never persisted, so it never needs to cross the connector seam
  into durable storage.

## 7. UX (designed, not asserted)
- **Recall is slower** (provider fetch + synth): a "searching your sources" state + streaming
  answer; distinguish "I do not know" from "still fetching."
- **Citations** show breadcrumb + the LIVE-fetched snippet inline ("here is what I just read"),
  a strong grounding signal; snippet is ephemeral so retention is a non-issue.
- **Ingestion UX** is largely unchanged (no big backfill needed for L0, since the provider is
  the index), which is itself a UX win: connect -> instantly queryable, no "indexing 18
  months" wait.
- Knowledge Bank IA unchanged (the derived brain stays).

## 8. Success criteria (re-pointed at the ICP)
- A real owner-operator business query that the derived layer misses is answered via
  `deep_recall` with a live citation, WITHOUT durable raw storage.
- The "dad's gift" control also works (as a recall sanity check, not the headline).
- The existing founder-loop e2e stays green; the loop's acceptance rate is measured on real
  users (the actual thesis test).
- The privacy posture (no durable raw bodies) is PRESERVED.

## 9. The one decision the founder still owns
v2 needs NO posture reversal to ship L0. The only posture question is the MINIMAL L1
relaxation (vectors-to-locate over raw, no raw bodies) and only if L0 measurably under-covers.
Governed-raw stays a deliberate, separately-approved, opt-in tier exactly as `database.md`
section 1 already specifies.
