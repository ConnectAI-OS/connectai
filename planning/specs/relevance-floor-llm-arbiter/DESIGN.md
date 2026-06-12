# Relevance floor rethink: LLM-as-arbiter (behavior over threshold)

Date: 2026-06-11
Status: Approved design, pre-implementation
Epic: `epic/ingest-query-hardening`

## Problem

The query system decides "best-effort-with-caveat answer" vs "honest decline" using an
absolute cosine-similarity threshold: `bestRelevance < thinRelevanceFloor()` (default 0.5,
env `COBRAIN_THIN_RELEVANCE_FLOOR`) in `router.ts` `declineOrBestEffort`. `bestRelevance` is
the max pre-rerank dense cosine similarity over the cited set.

That absolute threshold is an **engineering proxy** for "is this relevant?", and it is
**embedder-coupled**: it was calibrated on `mxbai-embed-large` (relevant content at sim
0.68-0.80) during the query-usability-redirection epic's re-measure. Production embeds with
`openai/text-embedding-3-small` at reduced 1024 dims, whose cosine scale is compressed and
shifted (measured against live prod: clean, directly-relevant business content lands at sim
~0.29-0.63, and the tight ceiling is rarely reached). So the same 0.5 threshold means two
completely different things on the two embedders.

Consequence (observed on live prod, AsterOps workspace): strong-match queries ground fine
("status update on my company" -> 5 citations), but **thin / borderline-relevant queries
decline instead of giving a caveated best-effort**. Example: "Summarize the latest Notion
notes about AsterOps strategy" has a genuinely related Notion note ("Q2 planning - rough
thoughts, trying to do too much this quarter"), but it sits below the mxbai-tuned 0.5 floor,
so it declines rather than best-efforts. This directly contradicts the founder's intended
behavior (D1, CLAUDE.md): "surface more information rather than silently declining ... above a
thin relevance floor it gives a best-effort answer carrying a visible, accessible CAVEAT;
below the floor (genuinely off-topic) it declines honestly."

The floor's IMPLEMENTATION (absolute geometric threshold) does not faithfully detect "genuinely
off-topic" across embedders, and an absolute threshold is the wrong abstraction for a semantic
judgment. We realign the floor with the intended BEHAVIOR.

## Decision

**Drop the absolute relevance threshold. Make the compose model the arbiter of "genuinely
off-topic," and make "is there any related data?" a simple, embedder-robust "did retrieval
return any candidate?" check.** The faithfulness gate stays as the hard anti-fabrication floor.

This was chosen over (a) a relative/distributional geometric floor and (b) per-embedder
absolute calibration, because the semantic "off-topic" judgment belongs to the model (which
is embedder-agnostic and already makes it), not to a geometric threshold that has to be
re-tuned per embedder and still fights the behavior.

## Behavioral contract

For a query over a workspace with at least one connected source:

| Situation | Behavior |
|---|---|
| Retrieval returns evidence; compose grounds it confidently | Confident answer, citations, NO caveat (unchanged) |
| Retrieval returns evidence; compose cannot ground confidently but the evidence is RELATED | Best-effort answer + caveat (model answers in best-effort mode and cites) |
| Retrieval returns evidence but the model judges it GENUINELY UNRELATED | Honest decline (model emits `INSUFFICIENT_EVIDENCE` in best-effort mode) |
| Retrieval returns NOTHING at all | Honest decline (no LLM call) |
| `connected.length === 0` | Hard decline (inviolable, unchanged) |

The "genuinely off-topic" judgment is the compose model's `INSUFFICIENT_EVIDENCE` signal, not a
cosine threshold. Best-effort never means fabricate: every cited `[id]` must exist in the
retrieved set (faithfulness gate), unchanged.

## Mechanism (surgical change in `router.ts`)

1. In `declineOrBestEffort`, REMOVE the leading gate:
   ```
   if (bestRelevance === undefined || bestRelevance < thinRelevanceFloor()) {
     return honestNoGrounding();
   }
   ```
   The best-effort rescue compose ALWAYS attempts when this function is reached (it is reached
   only when retrieval already returned >=1 candidate AND the primary compose returned
   `INSUFFICIENT_EVIDENCE` or failed faithfulness).

2. The decline now fires only when the RESCUE compose itself returns `INSUFFICIENT_EVIDENCE`
   (-> honest decline) or fails faithfulness (-> honest decline). `BESTEFFORT_COMPOSE_SYSTEM`
   already instructs "Reply EXACTLY INSUFFICIENT_EVIDENCE only when the evidence is genuinely
   UNRELATED to the question," which is exactly the semantic off-topic judgment we now rely on.

3. Remove `thinRelevanceFloor()`, `THIN_RELEVANCE_FLOOR_DEFAULT`, the `COBRAIN_THIN_RELEVANCE_FLOOR`
   knob, AND the now-dead `bestRelevanceOf` reducer (its only consumer was the removed gate), plus
   their `__*_FOR_TESTS` exports. KEEP the `ToolCitation.relevance` field plumbed through retrieval
   -> citations: it is meaningful retrieval metadata (set by semantic_search), harmless, and a future
   refinement could re-introduce a reducer to scale caveat WORDING (not to gate). YAGNI: remove the
   dead gate machinery, keep the data field.

4. The "is there any related data?" gate is the EXISTING empty-citations terminal
   (`uniqueCitations.length === 0` -> no-grounding decline, no LLM call). Unchanged. This is
   the embedder-robust replacement for the absolute floor: "retrieval returned a candidate
   within the (generous) rescue band" rather than "sim >= 0.5".

5. Reconcile `CLAUDE.md` (the D1 answer-posture line) and `S3_CAVEAT_DESIGN.md` to the new
   posture: remove the literal "above a thin relevance floor" wording and state "the compose
   model judges relevance (its `INSUFFICIENT_EVIDENCE` signal); the faithfulness gate remains
   the hard anti-fabrication floor; the caveat is load-bearing UI; `connected === 0` stays the
   one inviolable hard decline." A dated posture clarification (handled like the governed-raw
   flip), IN SCOPE for this change because it removes the mechanism those docs describe.

## Explicitly unchanged (out of scope)

- The confident-answer path (primary `COMPOSE_SYSTEM`): a confident, faithful answer still
  returns with no caveat.
- The dense retrieval bands in `hybrid-search.ts` (`DENSE_DISTANCE_CEILING` 0.5 /
  `DENSE_RESCUE_DISTANCE` 0.75 / `DENSE_RESCUE_TOPK`). Those are a SEPARATE, lower layer that
  governs retrieval BREADTH (what candidates exist), not the answer/decline decision. The
  status-update query already grounds, so retrieval breadth is adequate for strong matches; if
  a future borderline case fails to RETRIEVE its evidence at all (vs being floor-cut at the
  router), that is a separate follow-up on the dense band.
- The faithfulness gate (`faithfulnessOk`): every cited `[id]` must exist in the retrieved set;
  zero citations is unfaithful. Unchanged.
- `connected.length === 0` hard decline; the capability-gap decline (named provider not
  connected); the `service-unavailable` outage decline. All unchanged.

## Accepted tradeoffs

- COST/LATENCY: dropping the floor adds ONE best-effort compose call for weak queries that
  previously floor-declined (only on the insufficient-primary path; bounded by one call).
  Latency is already ~17-33s on the multi-hop loop, so this is a real but bounded cost. The
  only guard is the existing zero-candidates check (no LLM call when retrieval is empty).
  Accepted by the founder.
- A best-effort answer over loosely-related evidence is, by design, PREFERRED to a silent
  decline (the caveat carries the uncertainty). The anti-fabrication safeguard is the
  faithfulness gate plus the `INSUFFICIENT_EVIDENCE` instruction.

## Testing

- Unit (router, hermetic, injected deps): a primary `INSUFFICIENT_EVIDENCE` with retrieved
  citations and a LOW relevance now reaches the rescue compose (previously floor-declined);
  if the rescue grounds + cites, the result is a caveated answer; if the rescue returns
  `INSUFFICIENT_EVIDENCE`, the result is an honest decline. Assert NO dependence on a relevance
  threshold (parametrize relevance low/undefined -> same behavior).
- Regression: the confident path (primary grounds) is byte-identical; `connected===0`,
  capability-gap, and `service-unavailable` declines unchanged; the existing golden eval set
  stays green (the seeded compose paths do not trigger the rescue, so they are unaffected).
- Live proof against prod (`scripts/dev/prove-query-live.ts`, tools registered +
  `runWithWorkspace`): the borderline "Notion notes about AsterOps strategy" query now returns
  a caveated best-effort grounded in the Q2-planning note (or an honest decline ONLY if the
  model judges it unrelated), while "status update" stays a confident answer and an off-topic
  query still declines.

## Notes / follow-ups (not this change)

- The retrieval distance scale is genuinely different on `openai-3-small@1024`; a separate
  decision is whether to switch embedders or recalibrate the dense `hybrid-search.ts` bands.
  This design deliberately scopes ONLY the router-level answer/decline floor.
- Latency (~17-33s on the multi-hop loop) is a separate, real concern tracked elsewhere.
