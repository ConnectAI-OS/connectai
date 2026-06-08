# Foundation Lift: Execution Plan (orchestrator playbook)

> Read this first. It tells a fresh session how to orchestrate the `epic/foundation-lift` work: the workflow, the stage graph, the per-stage loop, and where the per-section plans live. The full manifest is `PLAN.md`; each stage has its own detailed doc `F<n>-*.md` in this directory.

## What this epic does
Lift hardened infrastructure from predecessor (`/home/thor/repos/crew-workforce`) and FairShareEstate (`/home/thor/repos/FairShareEstate`) into cobrain-os, maximal-lift posture (port files, re-point coupling), to reach the MVP-0 "connected and queryable plus a small proof of action" surface. Rebuild only the loop abstraction.

## Resolved decisions (assumptions; override in the relevant F doc if changed)
- **D1** 1 user = 1 workspace (`Workspace.userId @unique`); auth resolves workspace from the user.
- **D2** Durable execution = pg-boss + the existing `ProposedAction` state machine (not Inngest).
- **D3** Auth = Firebase (lift predecessor's admin token-verify path); `workspaceId` is session-derived, never client-settable.
- **D4** Privacy = derived-durable / raw-ephemeral; connector `read()` drops raw bodies after synthesis.

## Stage graph (dependency-ordered)
```
F1 auth + tenancy spine ─┬─> F4 connection model + Gmail OAuth ─> F5 connectors-core + Gmail/Calendar ─┐
F2 vault + Credential ────┘                                                                            ├─> F7 approval gate + hashed ledger
F3 inference chokepoint ──────────────────────────────> F6 tool/query bus ─────────────────────────────┘
                                                                                                        └─> F8 (later) loop-svc thin slice
```
- **F1, F2, F3** are independent and can be built in any order (or parallel worktrees). F1 is the spine; do it first.
- **F4** depends on F2 (vault) + F1 (scoping). **F5** depends on F4. **F6** depends on F3 (inference) + F1. **F7** depends on F5 (act path) + F6 (bus). **F8** depends on F6 + F7.
- MVP-0 target = F1 through F7. F8 is the post-MVP loop.

## Per-stage orchestrator loop (run for every stage)
1. **Branch:** `git worktree add .worktrees/stage-F<n>-<slug> -b stage/F<n>-<slug> origin/epic/foundation-lift` (off the CURRENT epic tip, so it inherits merged stages).
2. **Implement:** dispatch one implementer subagent (general-purpose) using the "Implementer brief" section at the bottom of that stage's `F<n>-*.md`. The subagent works only in its worktree, self-validates with real commands (spin up `pgvector/pgvector:pg16` throwaway containers, run typecheck/lint/build/tests), and does NOT run git.
3. **Commit + PR:** orchestrator commits the subagent's work, pushes (`git push origin stage/F<n>-<slug>` - explicit branch, a hook blocks bare `git push`), opens a PR into `epic/foundation-lift`.
4. **Review:** run `/review <pr>` (parallel domain reviewers; pick reviewers per the stage's "Review focus").
5. **Address:** run `/addressReview` (a fix subagent) and loop `/review` + `/addressReview` until findings of ALL severities are resolved or explicitly waived with rationale (record in `~/.agentic-workflow/<repo-slug>/reviews/<pr>.json`).
6. **Merge:** `gh pr merge <pr> --squash` into the epic; `git fetch`; retire the worktree (`git worktree remove ... --force`).
7. **Advance:** branch the next stage off the updated epic tip.
8. **Final gate:** after F1-F7 are in the epic and the integration acceptance passes, open the `epic/foundation-lift -> main` PR and leave it for the human. Do NOT merge to main.

## Fresh-session bootstrap checklist
1. `git fetch origin`; confirm `origin/epic/foundation-lift` exists and read its log to see which `F<n>` stages are already merged (commit titles are `F<n>: ...`).
2. Read `EXECUTION_PLAN.md` (this file) + the next unmerged stage's `F<n>-*.md`.
3. Pick the next stage whose dependencies are all merged; run the per-stage loop.
4. The reference repos are read-only sources; never modify them.

## Environment gotchas (learned during the bootstrap)
- **Push:** always `git push origin <branch>` (a hook blocks bare `git push`).
- **rm:** a hook blocks `rm -rf`; remove single files with plain `rm`, or use `git worktree remove --force`.
- **prism-mcp** is unreachable; skip its session load/save steps in skills.
- **Docker:** validation may run `dev:stack` and throwaway `pgvector/pgvector:pg16` containers; always tear them down (`docker rm -f`), and free ports. An unrelated `serena-cobrain-os` container is fine.
- **Generated Prisma client** (`packages/database/src/generated/prisma`) is gitignored; run `npm run db:generate -w @connectai/database` after install before any api/loop typecheck.

## Validation expectations (every stage)
`npm install` clean; `npm run db:generate -w @connectai/database`; `npx turbo run typecheck` + `lint` green across workspaces; the stage's own acceptance criteria proven with real command output (migrations on pgvector, live OAuth/API calls where applicable, tenancy suite green); no leftover containers/processes.

## Source-repo path index
- predecessor app-side (auth, vault, oauth, gmail): `crew-workforce/agent-configuration-service/src/lib/{auth,vault,email/oauth,communication/providers/gmail,api}/`
- predecessor runtime (dispatch pipeline, dispatcher, llm, approval, audit, tools): `crew-workforce/agent-runtime-service/apps/api/src/{dispatch,dispatcher,tools,runtime,cron}/`
- predecessor packages: `crew-workforce/packages/{internal-auth,inference-models,observability,database}/`
- FS auth/scoping/architecture: `FairShareEstate/functions/src/{transport/rest/middleware,transport/rest/context.ts,application/{context,result,services,ports},data/firestore,infrastructure}/` + `functions/test/{unit,integration}/`

## Section plans in this directory
- `PLAN.md` - the full lift manifest (all verdicts, the cross-repo auth+scoping synthesis, risks).
- `F1-auth-tenancy-spine.md`, `F2-vault-credentials.md`, `F3-inference-chokepoint.md`, `F4-connection-model-oauth.md`, `F5-connectors-core.md`, `F6-tool-query-bus.md`, `F7-approval-ledger.md`, `F8-loop-svc.md`.
