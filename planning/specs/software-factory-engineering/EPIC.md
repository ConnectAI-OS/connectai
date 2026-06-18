# Software Factory Engineering Epic

Issue: `CON-374`

## Objective

Turn an engineering ticket in Paperclip into a controlled delivery pipeline that:

- triages the ticket into the right specialist lanes
- forces clarification before coding when the brief is underspecified
- requires architecture and verification planning before implementation
- executes implementation through `/specToProvenPR`
- stops at explicit human gates instead of silently drifting from plan to code to deploy

The goal is not "more agents." The goal is a deterministic factory where ownership, handoffs, proof,
review, and release are visible and reproducible.

## Non-goals

- redefining ConnectAI product requirements for unrelated feature work
- replacing GitHub, Paperclip, or CI with a new control plane
- allowing agents to self-certify "done" without runtime proof and review-to-zero

## Core contract

Every engineering issue enters the same parent pipeline:

1. `TicketTriager` normalizes scope, identifies required lanes, and opens child issues only when durable parallel ownership exists.
2. `CTO` produces or confirms the technical plan, boundaries, and stage split.
3. Required specialists execute their owned slice:
   - `UIDesigner`
   - `FrontendEngineer`
   - `BackendEngineer`
   - `SecurityReviewer`
   - `QAEngineer`
   - `ReleaseOperator`
4. Any stage that writes code must run through `/specToProvenPR`.
5. No stage is complete until proof, review-to-zero, and green tests/CI are all satisfied.

## Required skills by stage

### Intake and ambiguity handling

- `/withInterview`
  - mandatory when the ticket is ambiguous, solution-biased, or missing acceptance signals
- `/officeHours`
  - optional when the request is still product-brainstorming rather than implementation-ready

### Architecture and execution

- `/specToProvenPR`
  - mandatory for any approved engineering build stage
  - every code-writing ticket must follow the normalized execution contract in `planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md`

### Quality gates

- strongest available review surface
  - `codex review` in this runtime
  - human PR review where available
- live app proof
  - real UI/API execution, not unit tests alone
- ticket-type QA evidence
  - UI, backend, infra, and docs tickets must satisfy the contract in [QA_VERIFICATION_CONTRACT.md](QA_VERIFICATION_CONTRACT.md)

## Delivery lanes

### Lane A: direct implementation

- Preconditions:
  - accepted scope
  - no product ambiguity that would change architecture
  - no first-of-kind security or migration risk
- Outcome:
  - `CTO` plans one or more PR stages and the engineering team executes through `/specToProvenPR`

### Lane B: design-first

- Preconditions:
  - UI or UX behavior is material
  - copy, layout, flows, or interaction model are not settled
- Outcome:
  - `UIDesigner` owns the design brief first
  - implementation starts only after design approval

### Lane C: architecture-first

- Preconditions:
  - migrations, new contracts, auth changes, infra changes, or first-of-kind runtime behavior
- Outcome:
  - `CTO` emits the stage packet first
  - implementation workers stay blocked until the stage packet exists

### Lane D: blocked or external

- Preconditions:
  - missing credentials
  - missing provider approval
  - CI/CD environment gap
  - unresolved policy/security decision
- Outcome:
  - parent issue records blocker, owner, and unblock action
  - no fake "in progress" status once work is waiting on an external dependency

## Parent issue flow

### Stage 1: triage

- Decide whether `/withInterview` is required.
- Classify required specialist lanes.
- Write the parent issue summary in normalized form:
  - problem
  - desired outcome
  - acceptance evidence
  - blockers
  - next owner

### Stage 2: architecture packet

- `CTO` confirms:
  - stage split
  - verification plan before coding
  - required specialists
  - stop conditions and human gates

### Stage 3: specialist execution

- Create child issues only for durable parallel ownership.
- Each code-writing child issue references the relevant approved spec/doc and executes via `/specToProvenPR`.
- Each code-writing child issue uses the normalized execution template from `planning/specs/software-factory-engineering/GITHUB_ISSUE_CONTRACT.md`.

### Stage 4: proof and review

- Runtime proof captured.
- Ticket-type QA evidence captured.
- Review loop driven to zero findings.
- Tests and CI green.

### Stage 5: PR and deploy handoff

- PR opened with proof package.
- Stop for human merge approval.
- After merge, release/deploy owner runs the deploy path and smoke verification.

## Acceptance for this epic

- A written factory packet exists for Paperclip engineering issue routing and handoffs.
- The packet explicitly binds ambiguous issues to `/withInterview`.
- The packet explicitly binds implementation stages to `/specToProvenPR`.
- The packet includes a reusable engineering issue contract with required spec, proof, review, and CI fields.
- Child issues are defined as a deliberate concurrency tool, not default noise.
- Done states distinguish `done`, `in_review`, `blocked`, and `waiting_on_external`.

## Recommended next implementation stages

1. Persist a workspace-scoped engineering workflow manifest using the company-skill revision path.
2. Add a Paperclip issue-orchestration worker that can read that manifest and normalize parent issues.
3. Add GitHub/CI release-state projection so merged PRs and deploy proof reflect back into Paperclip.
