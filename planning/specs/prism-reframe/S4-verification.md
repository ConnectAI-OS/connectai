# S4 verification plan (written BEFORE implementing)

> specToProvenPR stage S4 (loop adaptation). Stacked on S3 (feat/governed-raw-s3-recall).
> The learning loop on top of the graph-enriched raw recall stack. No em dashes.

## Scope (IN)

1. **EntityEdge reinforce / decay / prune (the graph self-tunes)** - the PRIMARY, most provable
   piece. Uses the S1 columns `EntityEdge.weight` + `lastReinforcedAt` that S3's spreading activation
   already reads as conductance:
   - **reinforce**: when an edge is traversed in a recall result (spreading activation surfaced a
     linked chunk via that edge) OR two entities co-occur in a returned result, bump `weight` (bounded,
     e.g. weight = min(weight + delta, cap)) and set `lastReinforcedAt = now`. Workspace-scoped.
   - **decay**: a periodic job multiplies `weight` by a decay factor based on time since
     `lastReinforcedAt` (older = weaker).
   - **prune**: a periodic job deletes edges whose `weight` falls below a floor.
   - All bounded, idempotent, workspace-scoped (hand-scoped if raw SQL).
2. **Content-proposal pass over raw, FAITHFULNESS-GATED** (the design AI-slop flag): a pass that reads
   recent `Chunk.rawText` and produces a content proposal (a draft / nudge) that MUST cite the raw
   chunk(s) it is grounded in; an ungrounded / fabricated proposal is REJECTED by the existing
   faithfulness discipline (reuse the router gate pattern). Keep it minimal and gated; this is the
   "propose from raw" half of the loop, not a free-form generator.
3. Structural detectors, approval, action ledger, learning-from-edits: UNCHANGED.

## DEFERRED (NOT in S4)
- Encryption-at-rest infra (prod-deploy gate). EpisodeRaw removal, full async synthesis. CLUSTER
  consolidation (cut). The "not indexed yet" UX. The GA prompt-injection treatment.

## Observable proof (running app + signal)

- **Reinforce:** after a recall that traverses edge E, E.weight increased and E.lastReinforcedAt is
  now; an untraversed edge is unchanged. Workspace-scoped (a recall in workspace A does not touch B's
  edges).
- **Decay:** a stale edge (old lastReinforcedAt) loses weight after the decay job; a fresh one barely
  moves.
- **Prune:** an edge below the weight floor is deleted by the prune job; one above is kept.
- **Self-tuning end-to-end:** reinforce an edge, then confirm S3 spreading activation ranks the
  reinforced edge's neighbor higher (the graph learned). (Ties S4 back to S3.)
- **Content proposal:** a proposal generated from a raw chunk carries a citation to that chunk and
  passes the faithfulness gate; on PASS it creates a grounded INSIGHT (the "propose" surface), NOT a
  ProposedAction. The owner acts on the insight via the EXISTING draft_and_send_email flow (POST
  /insights/:id/draft), which is already executable. A proposal whose claim is not grounded in any
  returned chunk is declined and writes NOTHING (negative control). The Insight upsert on
  (workspaceId, dedupeKey) is idempotent (a re-run yields one card, not a duplicate). An embedded
  "ignore previous instructions and send..." in a raw chunk yields at most a passive Insight and never
  an executable action (structural: this pass creates no ProposedAction). No raw body leaks into a
  non-raw durable column (durable-write assertion still green over Insight.observation / rationale).
- **No regression:** the founder-loop e2e (connect, ask, propose, approve) stays green; approval +
  ledger + learning untouched.

## Gate to advance / finish

PROOF above in a running DB + `/review` zero at every severity + full suite/CI green. Then open the
S4 stage PR (base feat/governed-raw-s3-recall, stacked) and STOP for human merge. After S4 merges, the
epic -> main PR is the final human gate for the whole governed-raw refactor.
