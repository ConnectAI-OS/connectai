# MVP-0 Build: Execution Plan (orchestrator playbook)

> Read this first. It tells a fresh session how to orchestrate the `epic/mvp0-build` work: the workflow, the stage graph, the per-stage loop, and where the per-section plans live. The full manifest is `PLAN.md`; each milestone has its own detailed doc `M<n>-*.md` in this directory.

## What this epic does

Take cobrain-os from "substrate proven" to a **genuine MVP-0 product**: a founder connects Gmail (and Calendar), ConnectAI derives a real company brain (embeddings, resolved entities, bi-temporal facts, summaries), answers grounded natural-language + temporal + policy queries through a typed retrieval-tool vocabulary, proactively surfaces read-only insights, and drafts the 2-action approval slice, all behind a real product UI (not curl/CLI). This is the build-out of MVP-0 as scoped in `planning/specs/company-brain-queryable-mvp/` (product.md REQs, TASKS.md TASK-2..15).

This is a **build-forward** epic, not a lift. The hard substrate already exists (foundation-lift F1-F7: auth/tenancy, vault, inference chokepoint, connection model + Gmail/Calendar OAuth, connectors-core, tool/query bus, approval gate + hashed ledger) and a **live gmail-live spike** (branch `stage/gmail-live`) already proved the end-to-end path live (connect -> read -> ingest derived facts -> `/query` with citations -> approve -> real send). Each milestone productionizes and deepens that proven path; we build forward on connectai's own code, not from reference repos.

## Baseline and the gmail-live spike

- **Baseline:** this epic branches off `origin/epic/foundation-lift` (the reviewed F1-F7 + Ollama + queryable-demo + emulator-auth baseline). The `epic/foundation-lift -> main` PR is a separate open human gate; landing it does not block planning.
- **The gmail-live spike (`stage/gmail-live`) is the working reference** M1/M3/M5 productionize: `scripts/dev/{connect-gmail,ingest-gmail,gmail-read-smoke,draft-reply,ask,approve}.ts`, `apps/api/src/application/services/ingest/gmail-synthesize.ts` (Ollama no-PII synthesis), `apps/api/src/application/services/query/answer-question-tool.ts`, `apps/api/src/application/approval/real-or-stub-act-port.ts`. **Before M1, land the gmail-live spike into the epic** (review + merge `stage/gmail-live`, or cherry-pick its scripts/services) so M1 starts from the proven synthesis path. If it is not landed, M1's implementer reads it as a read-only reference at the `stage/gmail-live` branch.

## Resolved decisions (assumptions; override in the relevant M doc if changed)

- **D1** 1 user = 1 workspace; `workspaceId` is session-derived, never client-settable (inherited from F1).
- **D2** Durable execution + scheduling = pg-boss + the existing `ProposedAction` state machine (inherited from F-stack; M3 stands up pg-boss for scheduled sync + the insight pass).
- **D3** Privacy = derived-durable / raw-ephemeral (`.claude/rules/database.md`, BINDING). Every milestone that writes durable rows is bound by it: derived text + hashed handles + breadcrumbs only; `EpisodeRaw` is synthesize-and-discard under TTL; no raw bodies / subjects / names / addresses ever durable.
- **D4** Local-first dev parity: Ollama for text + embeddings, Firebase Auth emulator, dev vault fallback. Production providers (Anthropic, Infisical, real Firebase) are env-swapped, validated in M7.
- **D5** Embedding dimension: the schema pins `Embedding.vector` to `vector(1536)`; M1 resolves the model-vs-dim reconciliation (pick the embedding model and either match 1536 or migrate the pinned dim) as its first decision. All downstream HNSW retrieval (M2) inherits the resolved dim.

## Stage graph (dependency-ordered)
```
                          ┌─> M2 retrieval + tool vocabulary + router ─┐
M1 synthesis pipeline ────┼─> M3 ingestion orchestration + scheduling ─┼─> M5 product UI ─> M6 quality + 2nd source + health ─> M7 productionize
  (brain depth)           │        │                                   │
                          │        └─> M4 proffered insights ──────────┘
                          └────────────────────────────────────────────┘
```
- **M1** is the spine of the brain: embeddings + entity resolution + bi-temporal facts + summaries. **Do it first.** M2, M3, M4 all consume the brain it produces.
- **M2** (retrieval) depends on M1 (embeddings, entities). **M3** (ingestion orchestration + pg-boss) depends on M1 (it drives synthesis) and stands up the scheduler. **M4** (proffered insights) depends on M1 (brain) + M3 (the scheduled pass).
- **M5** (UI) depends on M2 (query surface) + M4 (insight feed) + the F7 approval path. **M6** depends on M5 (health/freshness surface in the UI) and adds the eval gate + Calendar-live + reconnection. **M7** depends on everything.
- **MVP-0 product target = M1 through M6.** M7 is go-live / productionization (real Firebase, Infisical, deploy, Google OAuth verification).

## Per-stage orchestrator loop (run for every milestone)
1. **Branch:** `git worktree add .worktrees/stage-M<n>-<slug> -b stage/M<n>-<slug> origin/epic/mvp0-build` (off the CURRENT epic tip, so it inherits merged milestones).
2. **Implement:** dispatch one implementer subagent (general-purpose) using the "Implementer subagent brief" at the bottom of that milestone's `M<n>-*.md`. The subagent works only in its worktree, self-validates with real commands (throwaway `pgvector/pgvector:pg16` containers, a local Ollama, the Firebase emulator where needed; typecheck/lint/build/tests), and does NOT run git.
3. **Commit + PR:** orchestrator commits the subagent's work, pushes (`git push origin stage/M<n>-<slug>` - explicit branch; a hook blocks bare `git push`), opens a PR into `epic/mvp0-build`.
4. **Review:** run `/review <pr>` (parallel domain reviewers; pick reviewers per the milestone's "Review focus" - the privacy/security lens is mandatory on every milestone that writes durable rows or touches the synthesis path).
5. **Address:** run `/addressReview` and loop `/review` + `/addressReview` until findings of ALL severities are resolved or explicitly waived with rationale (record in `~/.agentic-workflow/<repo-slug>/reviews/<pr>.json`).
6. **Merge:** `gh pr merge <pr> --squash` into the epic; `git fetch`; retire the worktree (`git worktree remove ... --force`).
7. **Advance:** branch the next milestone off the updated epic tip.
8. **Final gate:** after M1-M6 are in the epic and the integration acceptance passes, open the `epic/mvp0-build -> main` PR and leave it for the human. Do NOT merge to main.

## Fresh-session bootstrap checklist
1. `git fetch origin`; confirm `origin/epic/mvp0-build` exists and read its log to see which `M<n>` milestones are already merged (commit titles are `M<n>: ...`).
2. Read `EXECUTION_PLAN.md` (this file) + `PLAN.md` + the next unmerged milestone's `M<n>-*.md`.
3. Pick the next milestone whose dependencies are all merged; run the per-stage loop.
4. Confirm the gmail-live spike has been landed into the epic (or is reachable at `stage/gmail-live` as a reference) before M1.

## Environment gotchas (carried from the bootstrap + foundation-lift)
- **Push:** always `git push origin <branch>` (a hook blocks bare `git push`).
- **rm:** a hook blocks `rm -rf`; remove single files with plain `rm`, or use `git worktree remove --force`.
- **Secrets:** a detect-secrets hook blocks literal token strings in commands; generate via `openssl rand -hex 32`, never echo a literal secret.
- **prism-mcp** is unreachable; skip its session load/save steps.
- **Docker / ports:** validation may run `dev:stack` and throwaway `pgvector/pgvector:pg16` containers; always tear them down (`docker rm -f`) and free ports (4000/5173/9099/5432/6379/8082). An unrelated `serena-cobrain-os` container is fine.
- **Ollama:** the embeddings work (M1) and local query (M2) need a running Ollama with the chosen text + embedding models pulled; the implementer brief names them. If Ollama is unreachable the inference chokepoint returns `ERROR_LLM_PROVIDER_UNREACHABLE` (fail-closed) - that is expected, not a bug.
- **Generated Prisma client** (`packages/database/src/generated/prisma`) is gitignored; run `npm run db:generate -w @connectai/database` after install before any api/web/loop typecheck.
- **HNSW migration drift:** `prisma migrate dev` re-emits `DROP INDEX ..._hnsw`; the self-healing `prisma/manual-indexes.sql` reasserted by `db:migrate` is the established fix - any new vector index follows that pattern, not a raw migration.

## Validation expectations (every milestone)
`npm install` clean; `npm run db:generate -w @connectai/database`; `npx turbo run typecheck` + `lint` + `build` green across workspaces; the milestone's own acceptance criteria proven with real command output (migrations on pgvector, real Ollama embed/generate calls, live OAuth/API calls where applicable, the tenancy suite still green, a privacy assertion that no forbidden field reached a durable row); no leftover containers/processes.

## Reference index (for implementers)
- **MVP-0 spec (the authority):** `planning/specs/company-brain-queryable-mvp/{product,engineering,TASKS,INGESTION,retrieval-tools-and-eval,insights-and-queries,design-brief,design-review-decisions,security-review}.md`.
- **Data model:** `planning/ERD.md` (Episode, EpisodeRaw, Chunk, Embedding, BrainFact, DerivedEntity, EntityRelation/EntityEdge, Summary, ProceduralRecord, Insight, ProposedAction, ActionLedgerEntry, ConnectionStatus).
- **Binding privacy rule:** `.claude/rules/database.md`.
- **The built substrate (read to extend, not re-create):** `packages/{database,inference,vault,connections,connectors-core,tool-bus,result}`, `apps/api/src/{middleware/auth,application,routes,controllers,transport}`.
- **The gmail-live spike (the proven reference):** branch `stage/gmail-live` - `scripts/dev/*.ts`, `apps/api/src/application/services/ingest/gmail-synthesize.ts`, `.../services/query/answer-question-tool.ts`, `.../approval/real-or-stub-act-port.ts`.
- **predecessor reference (read-only, for patterns only):** `crew-workforce/agent-runtime-service/apps/api/src/{dispatch,dispatcher,cron}/` (pg-boss-shaped scheduling/claim patterns for M3), `crew-workforce/.../gmail/{search,thread}.ts` (incremental historyId for M3).

## Section plans in this directory
- `PLAN.md` - the full MVP-0 build manifest (done-vs-remaining, the milestone breakdown, cross-cutting decisions, risks).
- `M1-synthesis-pipeline.md`, `M2-retrieval-and-tools.md`, `M3-ingestion-orchestration.md`, `M4-proffered-insights.md`, `M5-product-ui.md`, `M6-quality-and-second-source.md`, `M7-productionize.md`.
