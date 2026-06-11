# S3 design spec: best-effort-with-caveat + the thin relevance floor

> **SUPERSEDED IN PART (2026-06-11):** the ABSOLUTE thin-relevance floor described here was removed. It was calibrated for mxbai and silently declined related-but-thin content on the production embedder (openai-3-small@1024). The best-effort-vs-decline decision is now the compose model's INSUFFICIENT_EVIDENCE judgment (LLM-as-arbiter); see `planning/specs/relevance-floor-llm-arbiter/DESIGN.md`. The rest of this doc (the caveat component, terminal-states map, copy table, a11y, faithfulness gate, `connected===0` hard decline) still stands.

> **Status: design gate for Stage 3 (required before any S3 code, per REDIRECTION_PLAN.md section 5 / review consensus).** Authored 2026-06-11. Realizes founder decision D1 (resolved 2026-06-10): thin relevance floor, best-effort-with-caveat above it, honest decline below, faithfulness gate as the hard anti-fabrication floor, `connected.length === 0` as the one inviolable hard decline. No em dashes (CLAUDE.md).

## 1. The change in one line

Today, when the compose model cannot confidently ground an answer it DECLINES ("I don't have enough connected information"). S3 makes the system, when there IS plausibly-relevant evidence (best-candidate relevance at or above a thin floor), give a BEST-EFFORT answer carrying a visible, accessible CAVEAT instead of declining. Below the thin floor (genuinely off-topic) it still declines honestly. The faithfulness gate (every cited id must exist in the retrieved set) is unchanged: best-effort never means fabricate.

## 2. The thin relevance floor (D1)

- **Metric:** the pre-rerank dense cosine similarity `sim` already carried on `RetrievedPassage` (the highest `sim` among the retrieved passages = the best-candidate relevance). Chosen because it is a model-judgment-free, already-computed signal; the faithfulness gate stays the separate anti-fabrication arbiter.
- **Calibration (from the post-S1 RE-MEASURE, real mxbai embeddings):** genuinely-relevant content (including keyword-disjoint paraphrases) lands at cosine DISTANCE 0.20-0.32, i.e. `sim` 0.68-0.80. Off-topic content that the dense rescue tier still surfaces sits around `sim` 0.25-0.40. The floor must therefore sit BETWEEN those bands.
- **Starting value (conservative, per the plan "start conservative, loosen against the golden set"):** `THIN_RELEVANCE_FLOOR = 0.5` (sim), env-tunable `COBRAIN_THIN_RELEVANCE_FLOOR`. At 0.5 a relevant query (sim >= 0.68) best-efforts; an off-topic query (sim <= 0.40) declines. Loosening (lowering) is a deliberate, evidence-backed follow-on.
- **Where it applies:** ONLY at the points that today produce a no-grounding decline despite having retrieved candidates (the compose `INSUFFICIENT_EVIDENCE` branch and the post-compose faithfulness-fail branch). It is a SECOND gate above the retrieval dense floor, not a replacement for it. When zero candidates were retrieved (`uniqueCitations.length === 0`) there is no `sim` to read, so that path stays an honest decline (and `connected.length === 0` stays the inviolable setup decline).

## 3. Terminal-states map

Every query resolves to exactly one of these four terminal states:

| State | When | `declined` | `reason` | `caveat` | UI treatment |
|---|---|---|---|---|---|
| **answer** | grounded, compose confident, faithfulness OK | `false` | (absent) | (absent) | normal answer + citations |
| **caveated-answer** | best-candidate `sim >= floor`, compose gave a best-effort answer, faithfulness OK | `false` | (absent) | present (the caveat sentence) | answer + citations + a visible, screen-reader-associated caveat banner |
| **honest-decline** | best-candidate `sim < floor` OR zero candidates OR compose-truly-insufficient below floor | `true` | `no-grounding` / `coverage-limit` / `stale` | (absent) | the honest decline copy (existing renderer) |
| **setup-decline** | `connected.length === 0`, or a named-but-unconnected provider | `true` | `capability-gap` | (absent) | the connect-a-source CTA (existing S0 renderer) |

Invariants: a `caveat` is present ONLY on a non-declined answer (`declined === false`). A declined answer never carries a caveat (the decline copy is the message). `clarifying` answers never carry a caveat.

## 4. Copy table (all reasons)

| Terminal state / reason | Copy |
|---|---|
| answer | (the composed answer) |
| caveated-answer (caveat text) | "Heads up: this is a best-effort answer from limited or loosely-related information in your connected sources. Treat it as a starting point and verify the specifics." |
| honest-decline / no-grounding | "I don't have enough connected information to answer that confidently." (existing) |
| honest-decline / coverage-limit | "That is before the period I have synced for this workspace." (existing) |
| honest-decline / stale | "The connected source for that may be out of date; reconnect it to refresh." (existing) |
| setup-decline / capability-gap (no sources) | "No sources are connected to this workspace yet. Connect a source to get started." (existing) |
| setup-decline / capability-gap (named provider) | "<Provider> isn't connected. Connect <options> to enable that." (existing) |

The caveat copy is a SINGLE fixed string (not model-authored) so it cannot be prompt-injected and reads consistently. The compose model's job is only to (a) produce the best-effort answer grounded in the evidence and (b) signal that it was thin (a sentinel the router maps to the fixed caveat), never to author the caveat prose.

## 5. Caveat component (the load-bearing UI)

- **Non-color trust signal:** an explicit text label "Best-effort answer" with a warning glyph (an outline triangle/info icon), NOT color alone. The signal must survive grayscale / color-blindness: the word "Best-effort" + the icon shape carry the meaning; color (a muted amber) is decorative reinforcement only.
- **Screen-reader association:** the caveat is rendered in a container with `role="note"` and `aria-label="Answer caveat"`, placed BEFORE the answer text in DOM order (so it is announced first), and the answer region references it via `aria-describedby` pointing at the caveat's id. So a screen-reader user hears "Answer caveat: best-effort answer from limited information..." before the answer content, never after or never.
- **Placement:** above the answer body, full-width, visually distinct (a bordered banner) but not modal/blocking. It does not hide the answer or the citations.
- **Both renderers (converged in S0):** the caveat renders on BOTH `AnswerView.tsx` (/ask) and `QueryWorkbench.tsx` (/brain). Add a shared `<AnswerCaveat caveat={...} />` component so the two surfaces cannot drift (mirrors the S0 `declineAction` convergence).

### Sketch
```
+--------------------------------------------------------------+
| [/!\] Best-effort answer                          (role=note)|
| This is a best-effort answer from limited or loosely-related |
| information in your connected sources. Verify the specifics. |
+--------------------------------------------------------------+
  <answer body, aria-describedby="answer-caveat-<id>">
  [citations ...]
```

## 6. Accessibility checklist (the a11y the review flagged at 1/5)

- Caveat carries meaning without color (text label + icon shape). [WCAG 1.4.1 Use of Color]
- Caveat is programmatically associated with the answer (`aria-describedby` + `role="note"`), announced before the answer. [WCAG 1.3.1, 4.1.2]
- Caveat contrast >= 4.5:1 against its background in both light and dark themes. [WCAG 1.4.3]
- The caveat is not a live region that interrupts; it is static content read in DOM order.
- Keyboard: no new focus traps; the caveat is non-interactive text (no tab stop) unless it later carries a "why" disclosure (out of scope for S3).

## 7. What S3 does NOT change

- The faithfulness gate (cited ids must exist). Best-effort answers still pass it or they decline.
- The `connected.length === 0` setup decline (inviolable hard decline).
- The capability-gap decline (named-but-unconnected provider).
- Retrieval (S2 already widened it). S3 is purely the late judgment + the answer/caveat surface.

## 8. Build order (sub-stages)

- **S3a (backend):** add `caveat?: string` to the OpenAPI `QueryAnswer` + `RoutedAnswer`; add the thin floor + the best-effort compose path + the caveat sentinel parse; thread `caveat` through the query route + MCP `ask`. App-proof: a borderline query (sim in the best-effort band) returns a caveated answer; an off-topic query (sim below floor) declines; a strongly-relevant query answers with no caveat; faithfulness still rejects fabrication.
- **S3b (frontend):** the `<AnswerCaveat>` component on both renderers, with the a11y above. App-proof (verify-web): the caveat renders, is screen-reader-associated, survives grayscale, on both /ask and /brain.
