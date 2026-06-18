# CON-386: Issue-Scoped Worktree Contract

Date: 2026-06-17
Owner: DXEngineer
Status: implemented in repo, orchestration metadata proposal recorded

## Decision

ConnectAI engineering execution should be **issue-scoped, not run-scoped**:

- every code-writing issue owns one mutable execution worktree
- later heartbeats for that same issue reuse that same worktree
- sibling issues must resolve to different worktree directories
- if two owners need to write code in parallel, the work must be split into separate child issues rather than sharing one checkout

This follows the software-factory enforcement plan in `CON-378` and tightens the repo helper to match it.

## Repo Contract Landed

The repo now codifies the contract in three places:

- `scripts/agent-worktree.sh` resolves its default key from `PAPERCLIP_TASK_ID` before `PAPERCLIP_RUN_ID`
- `scripts/test/agent-worktree-isolation.test.sh` proves both properties:
  - concurrent sibling work stays isolated
  - two heartbeats for the same issue reuse the same worktree path
- `CONTRIBUTING.md` and `package.json` expose one obvious operator path: `npm run test:agent-worktree`

## Minimal Metadata Required For Audit/Enforcement

Paperclip already injects most of the fields needed to audit this rule. The minimum stable tuple is:

- `issueId`
- `assigneeAgentId`
- `runId`
- `workspaceId`
- `workspaceRepoUrl`
- `workspaceStrategy`
- `workspaceCwd`
- derived `worktreeKey`
- derived `worktreePath`

The enforcement rule should be:

1. if a code-writing issue starts and no `issueId`-bound worktree exists, create one
2. if a worktree exists for that `issueId`, later heartbeats must reuse it
3. if the resolved `worktreePath` is already bound to a different open issue, reject execution
4. if two open code-writing issues point at the same mutable `workspaceCwd`, flag the run as invalid
5. if multiple agents need parallel edits, require child issues so each child receives its own `issueId` and worktree

## Surface Area Paperclip Should Expose

For the rule to be machine-checkable outside the shell helper, Paperclip should surface these fields in heartbeat context and run records:

- `executionWorkspace.issueId`
- `executionWorkspace.agentId`
- `executionWorkspace.key`
- `executionWorkspace.cwd`
- `executionWorkspace.repoUrl`
- `executionWorkspace.kind` with values `primary_checkout` or `issue_worktree`
- `executionWorkspace.mutableOwnerIssueId`

That gives the control plane enough information to detect shared mutable checkouts, enforce “one issue, one worktree”, and explain violations in the issue thread.

## Verification

Focused proof command:

```bash
npm run test:agent-worktree
```

Observed result after the change:

- concurrent sibling branches committed with zero cross-contamination
- same issue id reused one worktree across two simulated heartbeats
- primary checkout branch, HEAD, and dirty-state count remained unchanged

## DX Rationale

- **Feedback-loop latency**: issue reuse avoids creating fresh mutable directories every heartbeat
- **Least-surprise tooling**: one documented command proves the contract
- **Incrementality**: the same issue keeps its local state across heartbeats without sharing it across sibling issues
- **Cache correctness**: mutable state is isolated by issue boundary, so caches and generated files do not bleed across parallel engineering tasks
