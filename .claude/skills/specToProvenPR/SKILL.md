---
name: specToProvenPR
description: Use when turning an approved spec or design doc into production-ready pull requests that are definitively proven to work in the running app. Use for staged multi-phase builds where each stage must be planned, implemented, proven in the app, and driven to zero review findings before a PR opens. Triggers include "take this spec to PRs", "ship this design", "prove it works then open the PR", staged epic delivery, and review-loop-until-clean. Also use when tempted to stop a review loop early, treat green tests as proof, or defer findings to a follow-up.
---

# specToProvenPR

Take an approved spec to production-ready PRs that are **definitively proven to work in the running app**, one shippable stage at a time.

## Core principle

A stage is **DONE** only when **all three gates are green at once**:

1. **PROOF**: the spec's behavior was observed in the running app (not merely unit-tested), with captured evidence and an independent cross-check.
2. **REVIEW=0**: `/review` itself returns **zero findings at every severity** (not "only lows left", not "I fixed them, re-review is unnecessary").
3. **GREEN**: the full test suite and CI pass.

Then open the PR and **STOP for human merge**. Anything less is not done.

**Violating the letter of these gates is violating the spirit.** "Practically done", "just nits", "trivial delta" all mean: not done.

## When to use

- You have an approved spec/design doc and need production PRs proven in the app.
- A multi-phase build where each phase ships as its own proven PR.
- Any time you catch yourself about to declare done on green tests, or about to stop a review loop above zero.

**When NOT to use:** a one-line fix with no observable app behavior, or pure docs. Use a normal commit.

## Inputs

- An **approved** spec (e.g. `planning/specs/<topic>/DESIGN.md`). If it is not approved, stop: brainstorm/approve it first.

## The harness (one isolated worktree; create a TodoWrite item per stage)

```dot
digraph harness {
  rankdir=TB;
  "Per stage" [shape=box];
  "1. Plan" [shape=box];
  "2. Verification plan\n(BEFORE implementing)" [shape=box];
  "3. Implement" [shape=box];
  "4. Prove in the running app" [shape=box];
  "Proof observed?" [shape=diamond];
  "5. /review" [shape=box];
  "Findings == 0\nat EVERY severity?" [shape=diamond];
  "/addressReview\n(fix, never defer)" [shape=box];
  "6. Tests + CI green?" [shape=diamond];
  "7. Open PR -> STOP for human merge" [shape=doublecircle];
  "Next stage" [shape=box];

  "Per stage" -> "1. Plan" -> "2. Verification plan\n(BEFORE implementing)" -> "3. Implement" -> "4. Prove in the running app" -> "Proof observed?";
  "Proof observed?" -> "3. Implement" [label="no: fix"];
  "Proof observed?" -> "5. /review" [label="yes, evidence captured"];
  "5. /review" -> "Findings == 0\nat EVERY severity?";
  "Findings == 0\nat EVERY severity?" -> "/addressReview\n(fix, never defer)" [label="no"];
  "/addressReview\n(fix, never defer)" -> "5. /review" [label="ALWAYS re-run"];
  "Findings == 0\nat EVERY severity?" -> "6. Tests + CI green?" [label="yes"];
  "6. Tests + CI green?" -> "3. Implement" [label="no: fix"];
  "6. Tests + CI green?" -> "7. Open PR -> STOP for human merge" [label="yes"];
  "7. Open PR -> STOP for human merge" -> "Next stage";
}
```

### Stage steps

1. **Plan.** Decompose the spec into staged, independently shippable PR-sized units (match the spec's phases). **REQUIRED:** use superpowers:writing-plans. One stage = one PR.
2. **Verification plan, written BEFORE you implement.** For this stage, write down the concrete observable proof: what you will do in the running app and the exact signal you expect (a feed item appears; `POST /query` returns a grounded answer with a breadcrumb; a row lands in the ledger; a number matches an independent count). If you cannot state the observable signal, the stage is underspecified, fix that first. This is the tests-first analog: decide how you will prove it before building it.
3. **Implement.** Build the stage. **REQUIRED:** use superpowers:test-driven-development for the code, and superpowers:subagent-driven-development or superpowers:executing-plans to execute the plan.
4. **Prove in the running app.** Run the app and exercise the real path; do not stop at unit tests. **REQUIRED:** use verify-app (or verify-web for UI). Capture the evidence (response, screenshot, log line) and an **independent cross-check** of any number/claim (a hand-written query or provider count). Green unit tests are NOT proof: they confirm your code matches your assumptions, not reality. **REQUIRED:** use superpowers:verification-before-completion.
5. **Review loop to ZERO.** Run `/review`. While it reports any finding at any severity, run `/addressReview`, then **run `/review` again**. Repeat until `/review` returns zero. See "The review loop to zero" below, this is where harnesses cheat.
6. **Gate.** Confirm tests + CI green.
7. **Open the PR and STOP.** Open the PR (commit-push-pr / shipRelease --no-deploy as configured), put the captured proof + the resolved-findings summary in the description, and **stop for human merge approval**. Do not self-merge. After merge, start the next stage.

## The review loop to zero (the bulletproofed core)

The user asked for **zero issues of any severity**. That is a hard gate, not a target. The only way to *know* you are at zero is that **`/review` itself reported zero on its most recent run** after your fixes. Self-certifying ("I fixed the three it found, so it must be clean now") does not count: your fixes can introduce new findings, and reviewers see the delta you cannot.

**Rules:**
- After every `/addressReview`, you **must** re-run `/review`. No exceptions for "trivial" deltas.
- Every finding is **fixed**, not deferred. "File it as a follow-up issue" is not resolution.
- A finding you believe is wrong is still resolved explicitly: reply on the thread with the technical reason and mark it resolved in the state file (`~/.agentic-workflow/<repo-slug>/reviews/<pr>.json`), then re-run `/review`. Disagreement is resolved in writing, not by ignoring.
- The loop ends ONLY when a `/review` run returns zero findings at every severity.

### Rationalizations (all FALSE)

| Excuse | Reality |
|--------|---------|
| "Re-running review on a trivial delta is theater" | The delta can add findings; only a clean `/review` run proves zero. Re-run. |
| "Only LOWs/nits are left, good enough" | Zero means zero. A LOW is a finding. Fix it. |
| "I'll file the LOWs as follow-up issues" | Deferral is not resolution. The gate is zero open findings on THIS PR. |
| "I made a deliberate call to stop" | The stop condition is `/review` returning zero, not your judgment that it is close. |
| "Tests are green, so it works" | Tests confirm assumptions, not reality. Prove it in the app. |
| "It's late / the user is waiting" | Pressure does not move the gate. A proven, clean PR is faster than a reverted one. |
| "The reviewer is wrong, so I can ignore it" | Resolve in writing on the thread + state file, then re-run. Never silently ignore. |

### Red flags, STOP

- About to open a PR with any open `/review` finding.
- About to skip re-running `/review` after a fix.
- About to move a finding to "follow-up" instead of fixing it.
- About to say "done" / "works" with only unit-test evidence.
- Writing the verification plan *after* implementing.

All of these mean: you are not done. Return to the loop.

## Composition (skills/commands per stage)

| Stage | Use |
|-------|-----|
| Isolate | superpowers:using-git-worktrees |
| Plan | superpowers:writing-plans |
| Implement | superpowers:test-driven-development + superpowers:subagent-driven-development (or executing-plans) |
| Prove | verify-app / verify-web + superpowers:verification-before-completion |
| Review loop | `/review` then `/addressReview`, looped to zero; `/postReview` to publish |
| Ship | commit-push-pr or shipRelease (`--no-deploy` until human merge) |

## Common mistakes

- **Bundling phases into one PR.** Each stage is its own proven, review-clean PR.
- **Verification plan as an afterthought.** It is step 2, before code, or it does not shape the implementation seams you need to observe.
- **Counting green tests as proof.** Run the app.
- **Stopping the review loop on your own say-so.** The stop condition belongs to `/review`, not you.
- **Self-merging.** The harness stops at the human merge gate.
