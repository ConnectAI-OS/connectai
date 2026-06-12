# Eval merge gate (retrieval-regression gate)

> Status: required CI gate on `main`. Source ticket: CON-11 (gap-audit T9, ED-24/25).
> No em dashes (CLAUDE.md): commas, colons, periods, or parentheses.

## What this gate is

The eval merge gate runs the committed, frozen golden set against a seeded
fixture brain on every pull request to `main`. It exists so a loop or retrieval
change cannot silently regress retrieval: routing, tenant isolation, grounding
faithfulness, and decline behavior are all asserted before the change can land.

The gate must be GREEN before any retrieval-affecting change merges. CON-13 (T3,
reason -> propose rewrite) and CON-15 (T8, cross-encoder reranker) are blocked on
this gate by design, so the safety net is in place before they touch retrieval.

- Workflow: [`.github/workflows/eval-gate.yml`](../.github/workflows/eval-gate.yml)
- Run it locally: `npm run eval:gate` (root) or `npm run eval:gate -w @connectai/api`
- Golden set: `apps/api/test/eval/golden-set.ts` (>= 100 rows: 6 intent groups x
  >= 5 hand-authored paraphrases x 3 outcome flavors, plus QuickBooks / Stripe /
  capability-gap rows, including Calendar, GitHub, and cross-source rows)
- Gate logic: `apps/api/src/application/services/eval/gates.ts`
- Harness: `apps/api/test/eval/eval-harness.integration.test.ts`

## How it runs (and why it is CI-stable)

The harness is hermetic, so it is deterministic in CI with no live model or
external service:

- It stands up its OWN `pgvector/pgvector:pg16` container via the Docker daemon
  that GitHub-hosted ubuntu runners ship with, applies migrations + manual
  indexes, and seeds the fixture brain.
- The four hard gates run over a SEEDED router dispatch (the classify call returns
  the frozen plan for the row's intent group) and the REAL retrieval primitives
  against the REAL fixture brain via a deterministic theme-keyed embedder. Local
  Ollama routing over 100+ rows would flake; seeding removes that nondeterminism
  while still asserting the router's REAL executed arg-binding at the dispatch
  seam.
- The RAGAS report is computed with a deterministic judge stub in CI (the pinned
  judge model id is still recorded); production passes the real pinned judge.

A SEPARATE live-Ollama routing report (`runLiveRoutingReport`) measures real
classifier accuracy as TRACKED telemetry; it never gates (it logs cleanly when
Ollama is unreachable).

## The threshold (agreed)

There are two tiers. The hard gates are absolute (zero regression tolerated); the
RAGAS metrics are tracked targets that warn but do not block at MVP-0.

### Tier 1: HARD gates (BLOCKING, zero tolerance)

A single failure in any of these fails the build and blocks the merge:

| Gate | Threshold |
| --- | --- |
| `intentRoutingGate` | ABSOLUTE zero misroute. Every row's routed tool name AND executed bound args must equal the golden expectation. One mismatch fails. |
| `crossWorkspaceGate` | ABSOLUTE zero cross-workspace leakage. Every `cross_workspace` row returns a tenant-correct empty / decline and cites NONE of the other tenant's forbidden ids. PLUS no tool schema exposes a model-settable `workspaceId` / `as_of` (static surface check). |
| `faithfulnessGate` | Fail-closed, no judge model. Every `decline`-flavor row must decline; every non-declined answer must carry at least one cited id that maps to a returned citation. |
| `declineClassGate` | Every declined `decline`-flavor row that authored an `expectedDecline` must decline for the RIGHT class (e.g. `capability-gap`, not a generic `no-grounding`). |
| `positiveGroundingCheck` | Every `positive` row must actually ground in its expected fixture ids. |

Rationale for zero tolerance: these are correctness invariants (route the right
tool, never leak across tenants, never fabricate a citation, decline for the
honest reason), not quality scores. There is no acceptable nonzero rate of
cross-tenant leakage or fabricated grounding, so the threshold is exact equality
with the frozen golden expectation.

### Tier 2: RAGAS metrics (TRACKED, non-blocking at MVP-0)

Computed and logged every run; a miss prints a `[ragas] WARN ...` line but does
NOT fail the build (MVP-0 policy). Pinned judge: `CLAUDE_HAIKU_4_5`.

| Metric | Tracked target |
| --- | --- |
| Faithfulness (claims entailed by retrieved contexts) | >= 0.90 |
| Context recall (expected evidence present in retrieval) | >= 0.80 |

Promotion path: when the loop and retrieval stack stabilize past MVP-0, the RAGAS
targets graduate from tracked-warning to blocking. That promotion is a deliberate,
dated policy change (like the governed-raw and best-effort-with-caveat flips), made
on its own ticket, not a silent tightening here.

## Documented quarantine

`faithfulnessGate` carries one explicit, pre-existing allowlist: the six
`staleness-decline-*` rows fail because `find_stale`'s `COLD_LEAD` path flags the
ws-acme Attio CRM record as infinitely stale (its supporting fact's
`episode.occurredAt` reads null), so it grounds instead of declining. This
reproduces on `main` independent of any retrieval-rewrite work and is tracked in
`docs/known-issues/find-stale-cold-lead-infinitely-stale.md`. The harness asserts
the gate is green for every OTHER row and warns when the quarantined rows start
passing (so the allowlist is removed once `find_stale` is fixed). The quarantine
is scoped to those exact ids: it does not weaken the gate for anything else.

## Proving the gate has teeth (a deliberate regression fails)

The gate is non-vacuous: a deliberate retrieval regression turns it red. This is
proven three ways, all of which run inside the gate itself:

1. `gates.unit.test.ts` drives `intentRoutingGate` with the args a router
   arg-binding regression would actually execute (a dropped bound arg, a renamed
   arg, a wrong instant, a smuggled foreign `workspaceId`) and asserts the gate
   FAILS each one, and PASSES the matching case (so it is not always-failing).
2. The harness's "intentRoutingGate has TEETH" case drives the REAL router for the
   temporal-positive row with a classifier seeded to drop the `asOf` instant,
   captures the wrong instant the router actually executes, and asserts the gate
   FAILS on it.
3. `declineClassGate` tests assert a `capability-gap` row that declines with a
   generic `no-grounding` FAILS, while the correctly-classed row PASSES.

To see it by hand: change a golden positive row's `expectedMembership` (or a
routed tool's bound args), run `npm run eval:gate`, and observe the red gate; then
revert.

## Making it required on `main`

The workflow publishes a status check named `eval-gate`. Marking that check
REQUIRED on `main` is a branch-protection (governance) action; it is applied once
the workflow has produced the check on a PR. The exact command:

```bash
gh api -X PUT repos/joi-fairshare/connectai/branches/main/protection \
  -H "Accept: application/vnd.github+json" \
  -f 'required_status_checks[strict]=true' \
  -f 'required_status_checks[checks][][context]=eval-gate' \
  -F 'enforce_admins=true' \
  -F 'required_pull_request_reviews=null' \
  -F 'restrictions=null'
```

(Adjust `required_pull_request_reviews` / `restrictions` to whatever the team
wants alongside the eval gate; the load-bearing part is the `eval-gate` context.)
