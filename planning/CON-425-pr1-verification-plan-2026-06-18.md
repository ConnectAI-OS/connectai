# CON-425 PR 1 Verification Plan

Date: 2026-06-18
Issue: `CON-425`
Scope: connector-factory restart, PR 1 only

## Grounding note

- ConnectAI MCP tools were not exposed in this runtime, so no company-brain citations were available.
- The Paperclip factory-contract document `CON-400` was referenced by the issue, but the document body was not directly retrievable in this shell before implementation. Execution is grounded in the issue description plus the approved packet:
  - `planning/specs/connector-factory-automation/PR_BREAKDOWN.md`
  - `planning/specs/connector-factory-automation/PROVISIONING_AND_VERIFICATION_PLAN.md`
  - `planning/specs/connector-factory-automation/API_CONTRACT.md`
  - `planning/specs/con333-connector-request-ux/PRODUCT_SPEC.md`
  - `planning/specs/con333-connector-request-ux/UX_SPEC.md`
  - `planning/CON-331-connector-factory-architecture-2026-06-17.md`

## Success condition

Accepted connector requests can be stored in normalized form with:

1. a deterministic provider slug
2. a deterministic dedupe key keyed by provider slug + deployment context
3. internal request-status and release-state enums
4. a public intake contract that accepts the PR 1 submission payload and persists it without introducing requester-facing status APIs

## Observable proof before coding

### Proof 1: accepted request persistence

- Exercise `POST /connector-requests` with a valid payload.
- Expect:
  - `200` response
  - response body contains `status: "accepted"`
  - one `ConnectorRequest` row exists with normalized slug, dedupe key, `status=accepted`, and `releaseState=not_started`

### Proof 2: dedupe convergence

- Exercise the same request twice, with equivalent provider naming/whitespace and the same effective deployment context.
- Expect:
  - second response remains successful
  - response body contains `dedupeState: "duplicate"`
  - only one canonical `ConnectorRequest` row exists for that dedupe key

### Proof 3: scope guard

- Inspect the route surface covered by this PR.
- Expect:
  - no requester-facing `GET /connector-requests/:id`
  - no lifecycle timeline or release-status read surface added for public callers

## Verification commands

- `npm run test -w apps/api -- connector-requests`
  - or the narrowest equivalent Vitest invocation if the workspace script does not support file targeting
- `npm run db:generate -w @connectai/database`
  - if schema changes require regenerated Prisma types

## Residual risk to call out in PR

- This PR stores canonical accepted requests only; it does not yet create Paperclip parent issues, classify lanes, or project live release state.
- The dedupe policy intentionally collapses near-identical requests by provider slug + deployment context and does not yet preserve multi-request demand analytics as separate rows.
