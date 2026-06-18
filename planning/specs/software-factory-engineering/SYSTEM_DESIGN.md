# System Design

## Overview

The software factory is an issue-orchestration system, not a single agent prompt. It spans six durable
surfaces:

1. Paperclip parent issue intake
2. workflow classification and specialist routing
3. stage packet generation
4. implementation execution via `/specToProvenPR`
5. proof and review gating
6. PR and deploy status reflection

The design principle is that every handoff must be visible in one of two places:

- the Paperclip parent issue state
- a child issue owned by a different specialist with a real completion dependency

## Core entities

### EngineeringWorkflowManifest

- Purpose:
  - workspace-scoped policy that describes how engineering tickets should be routed
- Key fields:
  - `roles[]`
  - `triageRules[]`
  - `issueContract`
  - `executionContract`

This can be stored as a company-skill manifest revision in the existing staged import/approve/activate path.

### EngineeringFactoryRun

- Purpose:
  - one orchestration attempt against a parent issue wake
- Key fields:
  - `issueId`
  - `runId`
  - `stage`
  - `attempt`
  - `claimOwner`
  - `idempotencyKey`
  - `decisionRefs[]`

### EngineeringFactoryDecision

- Purpose:
  - captures why the workflow chose a lane, created a child issue, or stopped
- Key fields:
  - `issueId`
  - `decisionType`
  - `reasonCode`
  - `owner`
  - `evidenceRef`

## Role model

### TicketTriager

- normalizes the ticket
- decides whether `/withInterview` is required
- maps the issue into one or more specialist lanes
- creates child issues only when ownership can proceed independently

### CTO

- owns technical direction
- writes or approves the stage packet
- defines verification before implementation
- decides when migrations, auth, policy, or infra work force an architecture-first path

### UIDesigner

- owns user flows, copy framing, visual direction, and mockup acceptance
- blocks implementation when design ambiguity would materially affect engineering work

### FrontendEngineer / BackendEngineer

- execute their scoped stage through `/specToProvenPR`
- capture runtime proof and rerun review until zero findings
- populate the normalized execution contract fields before coding starts

### QAEngineer

- validates proof quality, regression coverage, and live acceptance behavior

### ReleaseOperator

- owns deploy, smoke verification, and release-state reflection after merge

## State model

### Parent issue states

- `new`
- `triaging`
- `awaiting_clarification`
- `architecting`
- `ready_for_execution`
- `executing`
- `in_review`
- `waiting_on_external`
- `done`
- `blocked`

### Child issue types

- `design`
- `architecture`
- `frontend`
- `backend`
- `security`
- `qa`
- `release`

## Classification rules

### Requires `/withInterview`

- no clear success signal
- multiple reasonable product interpretations
- missing environment or deployment target
- request bundles product, design, and engineering choices into one vague statement

### Requires design child issue

- layout or user-flow changes are central
- UI copy or visual hierarchy is undecided
- multiple screens or states are implied without a reviewed mock or brief

### Requires architecture child issue

- schema changes
- auth changes
- new background workers
- new external service dependencies
- first-of-kind cross-cutting runtime behavior

### Requires direct implementation only

- scope is clear
- acceptance is observable
- no design or architecture uncertainty blocks execution

## Proof policy

Every implementation stage must define proof before coding:

- user-visible signal
- runtime path to exercise
- expected evidence artifact
- independent cross-check when a count or derived claim is involved

Accepted evidence examples:

- API response with expected grounded fields
- screenshot of the running UI
- log line proving the stage executed
- database or queue state cross-check

Rejected evidence examples:

- green unit tests alone
- "it should work"
- unreviewed reasoning without runtime execution

Ticket-type minimum QA evidence is defined in [QA_VERIFICATION_CONTRACT.md](QA_VERIFICATION_CONTRACT.md). Parent issues and child issues should reference that contract when the proof package is assembled or reviewed.

## Review policy

- The workflow ends a code stage only when the latest review surface reports zero findings.
- Fixing findings without re-running review is invalid.
- Follow-up issues do not satisfy open review findings on the current PR.

## Issue contract policy

Every code-writing engineering ticket should be renderable from one normalized issue contract:

- identity
  - parent issue, stage id, owner, repo, and branches
- scope
  - approved spec, expected outcome, in-scope changes, out-of-scope changes
- proof
  - runtime path, required artifacts, cross-check, QA requirement
- review and merge gates
  - reviewer path, zero-findings rule, green CI requirement, human merge requirement
- live status
  - factory stage, proof status, review status, CI status, blocker, next action

The markdown reference contract lives at `planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md`.

## Deploy policy

- Opening the PR is not deployment.
- Merge approval is human-gated.
- After merge, deploy and smoke ownership must be explicit.
- Release status should only advance after the actual deployment proof exists.

## Child issue creation rule

Create a child issue only when all three conditions hold:

1. a different owner is accountable
2. the work can progress independently
3. the parent issue must wait on the result

If those conditions are not met, keep the work on the parent issue.
