# KNOWN ISSUE: find_stale COLD_LEAD flags an active CRM record as "infinitely stale"

**Status:** OPEN, pre-existing (present on `main` HEAD 691523c, independent of the query-usability-redirection work).
**Discovered:** 2026-06-10, while running the eval-harness gate during the Stage 0 build.
**Quarantined:** `apps/api/test/eval/eval-harness.integration.test.ts` excludes rows `staleness-decline-0..5` from the `faithfulnessGate` assertion (search for `KNOWN_PREEXISTING_STALENESS_FAILURES`). Remove the quarantine when this is fixed.

## Symptom

The 6 `staleness-decline` golden rows fail `faithfulnessGate`: each is supposed to DECLINE (ws-acme has no cold lead; only ws-globex seeds one) but instead grounds on the ws-acme Attio CRM record:

> "The Attio CRM opportunity is active with relationship context and recent stage activity."

## Root cause (diagnosed, not yet fixed)

The seeded harness routes the staleness-decline rows to `find_stale(COLD_LEAD, thresholdDays:14)` against ws-acme, with the server clock pinned to `2026-06-01` (confirmed: a debug log showed `find_stale` receives `now=2026-06-01`). The ws-acme Attio entity is `DerivedEntityKind.CUSTOMER` (`fixture-brain.ts`, `acmeAttioEntity`) with its supporting fact's episode `occurredAt = 2026-05-22` (~10 days before the pinned now, well under the 14-day threshold), so it should NOT be cold.

It is returned anyway. The only path to that, given the clock is correct, is the **"infinitely stale"** branch of the COLD_LEAD scan (`apps/api/src/application/services/query/tools/find-stale.ts`, ~lines 164-173):

```ts
let lastContactedAt: Date | null = null;
for (const f of e.brainFacts) {
  const occ = f.episode?.occurredAt ?? null;
  if (occ && (!lastContactedAt || occ > lastContactedAt)) lastContactedAt = occ;
}
const ageMs = lastContactedAt === null ? Number.POSITIVE_INFINITY : now.getTime() - lastContactedAt.getTime();
if (ageMs >= thresholdMs) { /* flagged cold */ }
```

So `f.episode?.occurredAt` is reading **null** for the Attio fact, making `lastContactedAt` null -> `ageMs = Infinity` -> flagged cold regardless of the clock.

## Where to look for the fix

- Why does the Attio fact's `episode` relation (`brainFacts[].episode.occurredAt`) read null in the COLD_LEAD query, when `acmeAttioFact` is created with `episodeId: acmeAttioEp.id` and `acmeAttioEp.occurredAt = 2026-05-22`? Candidates: the nested `brainFacts.where` (APPROVED / validTo:null / expiredAt:null) vs the fact's flags; the `episode` relation name/selection; or whether the fixture actually links the fact to an episode that carries `occurredAt`.
- Decide the intended semantics: should an OPEN CUSTOMER/LEAD with NO last-contact instant be treated as cold ("infinitely stale", current behavior) or NOT cold (no signal)? The header comment says infinitely-stale-by-design, but that makes any contactless open entity a permanent false-positive cold lead. The fixture clearly intends the Attio opportunity to be ACTIVE, so either the fixture must give it a readable last-contact, or the rule must change.

## Acceptance for the fix

The eval-harness `faithfulnessGate` passes for `staleness-decline-0..5` WITHOUT the quarantine allowlist (delete `KNOWN_PREEXISTING_STALENESS_FAILURES` and its use, gate stays green).
