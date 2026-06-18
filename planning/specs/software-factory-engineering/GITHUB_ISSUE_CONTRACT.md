# GitHub Issue Contract

## Purpose

Normalize software-factory engineering execution tickets into one stable contract that humans, Paperclip workers, and GitHub reviewers can all consume without guessing what `/specToProvenPR` requires.

This contract applies to:

- Paperclip child issues that own code-writing execution
- optional mirrored GitHub issues for execution tracking
- PR descriptions and review handoff comments emitted from `/specToProvenPR` stages

## Required identity

- `parentIssue`
- `stageId`
- `stageOwner`
- `repo`
- `baseBranch`
- `headBranch`

## Required scope

- `approvedSpec`
- `problemStatement`
- `expectedOutcome`
- `inScopeChanges[]`
- `outOfScopeChanges[]`

## Required gating

- `requiredImplementationSkill`
- `proofPlan`
- `reviewerPath`
- `qaRequirement`
- `humanMergeRequired`

## Required status

- `factoryStage`
- `proofStatus`
- `reviewStatus`
- `ciStatus`
- `currentBlocker`
- `nextAction`

## Markdown body template

```md
## Summary
One paragraph naming the approved spec, the user or system outcome, and the exact execution slice this ticket owns.

## Execution Contract
- Parent issue:
- Stage ID:
- Stage owner:
- Required implementation skill: /specToProvenPR
- Approved spec:
- Repo / base branch / head branch:

## Scope
- Problem statement:
- Expected outcome:
- In scope:
- Out of scope:

## Proof Plan
- Runtime path to prove:
- Evidence artifacts required:
- Independent cross-check:
- QA requirement:

## Review And Merge Gates
- Reviewer path:
- Review must reach zero findings:
- Tests and CI must be green:
- Human merge required:

## Current Status
- Factory stage:
- Proof status:
- Review status:
- CI status:
- Current blocker:
- Next action:
```

## `/specToProvenPR` execution rules

Every code-writing engineering ticket must state all of the following up front:

1. the approved spec or design packet it is bound to
2. the runtime proof path it will execute before closure
3. the review path that must reach zero findings
4. the CI or test signal that must be green
5. the human merge handoff it is waiting on after proof is complete

Tickets are invalid for execution when they say "implement X" but omit any of those fields. This follows:

- `Feedback-loop latency`
  - the proof path must be named before code so the engineer can optimize for the shortest honest signal loop
- `Least-surprise tooling`
  - every ticket should make one obvious path to `build`, `test`, `prove`, and `review`
- `Signal over noise in CI`
  - closure requires an explicit green signal, not narrative confidence

## PR contract

Every PR body generated from a software-factory execution ticket must include:

- link to the Paperclip parent issue
- link to the approved spec or design packet
- stage id and owner
- proof checklist with runtime evidence
- review status and any resolved findings
- explicit statement:
  - `human merge still required: YES|NO`

## Closure contract

An execution ticket must not move to `done` until all of the following are explicit:

- proof artifacts exist
- the latest review pass is zero-findings
- required tests and CI are green
- the next owner is named when the work is waiting on merge, deploy, or QA

If one of those conditions is still pending, the ticket stays in `in_review` or `blocked`; it does not close on narrative alone.
