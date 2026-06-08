# MVP-0 Build: from proven substrate to a shippable product

> Delegation-ready plan. Goal: build cobrain-os out from the foundation-lift substrate (F1-F7, proven live by the gmail-live spike) to a genuine MVP-0 product, the surface scoped in `planning/specs/company-brain-queryable-mvp/` (product.md REQs, TASKS.md TASK-2..15). No em dashes in prose (CLAUDE.md). Privacy posture (`.claude/rules/database.md`) is BINDING on every durable write.
>
> Companion: `EXECUTION_PLAN.md` (the orchestrator playbook). Each milestone has its own detailed doc `M<n>-*.md`.

## 0. Where we are (done) vs what MVP-0 still needs (remaining)

**Done and proven live (foundation-lift F1-F7 + the gmail-live spike):**
- Auth + tenancy spine (F1): session-derived `{userId, workspaceId}`, SR-1/SR-2, ALS + Prisma `$extends`, tenancy suite.
- Vault + Credential (F2); inference chokepoint (F3, Ollama + Anthropic, lint-enforced single importer).
- Connection model + Gmail/Calendar OAuth (F4); connectors-core + Gmail/Calendar Connectors (F5).
- Typed tool/query bus (F6); approval gate + hash-chained ledger (F7).
- The brain schema exists (Episode/EpisodeRaw/Chunk/Embedding/BrainFact/DerivedEntity/EntityRelation/Summary/ProceduralRecord/Insight/ProposedAction/ActionLedgerEntry) with the pgvector HNSW index.
- **Proven live (gmail-live spike):** real Gmail connect -> read -> ingest derived facts (no-PII Ollama synthesis, 20 facts / 0 PII) -> `/query` grounded answer with citations -> approve -> real send to self -> hash-chained redacted ledger row.

**What the spike is NOT yet (the MVP-0 gap this epic closes):**
- The brain has **no depth**: ingest writes flat `BrainFact`s only. Nothing writes `Chunk`/`Embedding` (so no semantic search; the HNSW index is unused), no `DerivedEntity`/`EntityEdge` (no entity history), no `Summary`, no bi-temporal supersession (facts only append; no "what changed / as-of").
- The query layer is **one tool** (`answer_question`, keyword + full-set), not the typed vocabulary (semantic_search, query_facts, get_entity, get_entity_history, whats_changed, as_of, find_stale, lookup_policy) and has no router, no freshness.
- Ingestion is a **one-shot CLI**, not a pipeline: no two-phase cold-start, no scheduled re-sync, no incremental cursor, no coverage/freshness, and `read()` ignores its time-window filter (pulls most-recent-N).
- There is **no product surface**: everything is curl/CLI. No login, no browser connect, no take-action feed, no query UI, no brain view, no health.
- There is **no proactivity**: no proffered-insight detectors (REQ-E4).
- There is **no eval gate** (RAGAS + intent-routing + tenancy regression) and the **2nd source (Calendar) is never live-tested**; connection-health reconnection is unwired.
- Productionization (real Firebase/Infisical/deploy/Google OAuth verification) is untouched.

## 1. Milestone breakdown (delegation-ready)

Dependency-ordered. Each milestone is one worktree/PR (or a small PR series) into `epic/mvp0-build`. Effort: S/M/L/XL. Each maps to MVP-0 spec REQs/TASKs. Full detail in the per-milestone `M<n>-*.md`.

### M1 - Synthesis pipeline (brain depth) [XL]  -- TASK-6, embeddings; REQ-U2/U4
Turn the gmail-live spike's count/fact synthesis into the real derive step:
- **Embeddings:** add an embeddings path to `@connectai/inference` (Ollama for dev, e.g. `nomic-embed-text`/`mxbai-embed-large`; provider-swappable). Resolve the dim-vs-schema reconciliation (D5): match `vector(1536)` or migrate the pinned dim. Write `Chunk.derivedText` + `Embedding.vector` over derived text only (never raw).
- **Bi-temporal facts:** `BrainFact` with `validFrom`/`validTo` + a deterministic `factKey`; supersession (a new fact closes the prior on the same key) so "what changed / as-of" is answerable.
- **Entity resolution:** `DerivedEntity` + `EntityEdge`/`EntityRelation` from hashed handles (`participantsHash`), deterministic-first with optional LLM assist; never display names/addresses.
- **Summaries:** `Summary.summaryText` per episode/thread.
- **EpisodeRaw** synthesize-and-discard under a hard TTL; breadcrumbs `{provider, externalId, permalink}` on every durable row.
- **Acceptance:** ingest a real Gmail thread -> Chunks + Embeddings + bi-temporal facts + entities + summary written, all derived, 0 forbidden fields durable (asserted); a second ingest of an updated thread supersedes (not duplicates) a fact; HNSW query returns the new embedding.

### M2 - Retrieval + typed tool vocabulary + router [L]  -- TASK-7/8/9; REQ-U3/U4/U5, REQ-S4
- **Hybrid retrieval:** dense pgvector HNSW (over M1 embeddings) + keyword/BM25, fused with RRF; workspace-scoped (REQ-S3).
- **The 8 typed retrieval tools** as real `@connectai/tool-bus` tools with real bodies: `semantic_search`, `query_facts`, `get_entity`, `get_entity_history`, `whats_changed`, `as_of`, `find_stale`, `lookup_policy`.
- **Query router:** LLM intent -> tool sequence -> grounded answer; grounding/decline (no fabrication), citations to breadcrumbs, freshness ("as of last sync") on every answer.
- **Acceptance:** `/query` answers a semantic question (not just keyword), a temporal question ("what changed since X" / "as of Y"), and a policy question, each grounded with citations + a freshness stamp, and declines honestly when the brain lacks the answer. Replaces the spike's single `answer_question` tool.

### M3 - Ingestion orchestration + scheduling [L]  -- TASK-5; REQ-E1/E2, REQ-S1
- **pg-boss** stood up (D2) as the scheduler/job runner (lift predecessor dispatcher patterns: claim-CAS, advisory-lock, drain).
- **Two-phase cold-start:** a bounded recent window synthesized in minutes (the AC-1 activation gate, "first grounded answer in minutes") then an async backfill of accessible history.
- **Scheduled re-sync** + **incremental** (Gmail `historyId` cursor; fix `read()` to honor the time-window filter rather than most-recent-N).
- **Coverage / freshness** indicator (what is answerable now vs after backfill) + `EpisodeRaw` TTL lifecycle enforcement.
- **Acceptance:** connect -> a recent-window answer is available in minutes; a scheduled tick re-syncs and updates the brain; a second tick ingests only new episodes (incremental); freshness/coverage is queryable; raw zone is swept.

### M4 - Proffered insights (proactivity) [M]  -- TASK-12; REQ-E4
- The **1-2 deterministic detectors** (unanswered email, quiet thread) run on M3's scheduled pass and write **read-only** `Insight` cards (no action, no send) over the M1 brain.
- **Acceptance:** after a sync, the scheduled insight pass produces an unanswered-email / quiet-thread insight card surfaced without the user querying; commitment-mining / recurring-topic / policy-drift remain explicitly deferred to MVP-1.

### M5 - Product UI [XL]  -- TASK-13/14/15; REQ-U1/U3/U6, REQ-S2/S4
The web app (`apps/web`), replacing the CLI/curl surface. Grounded in `design-brief.md` + `design-review-decisions.md`:
- **Onboarding + Firebase login**; **browser "Connect Gmail/Calendar"** (the real OAuth round-trip via the F4 api routes, replacing `connect-gmail.ts`).
- **Take-action feed:** insight cards (M4) + drafted-action proposals (F7) with **one-tap approve / edit / reject**.
- **Query/chat surface** (M2) with citations + freshness; a **brain view** (entities/facts/summaries); **connection health + freshness** indicators.
- **Acceptance:** a founder logs in, connects Gmail in-browser, sees a recent-window answer + a proffered insight, asks a question and gets a cited answer, and approves a drafted action with one tap, all without touching a terminal.

### M6 - Quality gate + 2nd source + connection health [L]  -- TASK-2/10/11; REQ-S1/S2, REQ-E3
- **Calendar live:** ingest + query the second source end-to-end (proves cross-source).
- **Connection health + reconnection:** `ACTION_REQUIRED` (expired/failed auth) -> stale flag + reconnect prompt; answers from last-synced data flagged stale, never presented as current (REQ-S2).
- **Eval harness:** RAGAS faithfulness/context-recall + the deterministic gates (intent-routing accuracy, **zero cross-workspace leakage**) + a golden eval set (TASK-2). CI gate.
- **Acceptance:** a cross-source query answers over Gmail + Calendar with citations; an expired connection degrades honestly (stale flag, reconnect prompt); the eval harness runs green in CI with the hard gates enforced.

### M7 - Productionize / go-live [L]  -- REQ-O*, security-review.md
- Real **Firebase** auth (not emulator) + real **Infisical** vault (not AES dev fallback) + production **Anthropic** inference, all env-swapped and validated.
- **Deploy** (Railway per the stack docs) + the **pg-boss** scheduler running in prod; secrets/key-separation per `.claude/rules/database.md` §5 (derived-zone encryption at rest, key separation).
- **Google OAuth restricted-scope verification** (gmail.modify/gmail.send/Calendar): the long-lead, external CASA path - **start at M1, lands at M7**.
- **Acceptance:** a non-owner test user completes the verified OAuth flow against the deployed app; the brain, query, insight, and approval paths work against production providers; the security-review checklist passes.

### M8 - Post-live hardening [M]  -- gaps surfaced by the first real end-to-end test (`M8-post-live-hardening.md`)
The first live local run against a real Gmail proved the loop end to end and surfaced a cluster of real defects the hermetic suite missed: the query router leaks a raw tool-validation error into the answer (M8-1); the health pass is detect-only and cannot self-heal an `ACTION_REQUIRED` connection (M8-2); there is no disconnect/remove affordance in the UI or API, an agent-parity gap (M8-3); `dev:stack` seeds demo fixtures into the real default workspace (M8-4); freshness reads the brain `Connection.status` which can diverge from `ProviderConnection` after a health flip (M8-5); the seeded emulator owner has no password so the dev-owner sign-in fails first try (M8-6). The `ingest-calendar` connector-key bug already landed (PR #41); the Calendar `events.list` 403 is an external GCP-project precondition (M8-7). **Acceptance:** in the M8 doc.

### M9 - Integrate the cofounder's UI [L, inputs-gated]  -- replace/re-skin apps/web with the properly-built UI (`M9-ui-integration.md`)
A cofounder is building the UI app correctly (scaffolding + styling + design system). M9 pulls that into the epic as `apps/web`, preserving every M5 backend contract and invariant: the auth model (Bearer-on-fetch + cookie-only-for-the-OAuth-navigation, no `workspaceId` from the SPA), the openapi-generated typed-client seam, the derived-only render, UI/agent parity, and the MVP-0 behaviors (citations + freshness always, stale flagged + reconnectable, declined-as-texture, one-tap approve). Recommended mode: RE-SKIN (keep the proven auth/data layer, swap presentation) if the cofounder's stack is Vite/React; else REPLACE and re-implement the seam. **Inputs-gated:** the M9 doc carries an "Inputs required" section (UI source, stack, styling system, screen mapping) that must be filled before execution. **Acceptance:** the founder click-through passes on the new UI with the invariants intact.

## 2. Cross-cutting decisions (resolve once, applied across milestones)

- **D5 embedding model + dim (M1, blocks M2):** pick the dev embedding model (Ollama) and either match `vector(1536)` or migrate the pinned dim. All HNSW retrieval inherits it. Production embedding provider is named in M1, validated in M7.
- **Synthesis prompt + PII strip (M1):** the no-PII synthesis contract from the gmail-live spike (`gmail-synthesize.ts`: strict prompt + hard email-regex strip + count-summary fallback) is the floor; M1 generalizes it across chunk/fact/entity/summary extraction and adds a durable-write privacy assertion as a test gate (no forbidden field reaches any durable row).
- **Scheduling substrate (M3):** pg-boss + `ProposedAction` state machine (D2). The insight pass (M4) and re-sync (M3) are both pg-boss schedules.
- **Tenant scope everywhere:** every new retrieval path, raw-SQL vector query, and job runs inside the F1 workspace scope; raw `$queryRaw` vector reads hand-scope `workspaceId` (the `$extends` does not intercept raw SQL).
- **UI/agent parity:** every action the UI exposes (connect, query, approve, reconnect) is also a tool-bus/agent path, so the loop can later do what the user can (agent-native-reviewer lens on M5).

## 3. Risks and long-lead items

- **Google OAuth restricted-scope verification** (gmail.modify/gmail.send + Calendar): production needs OAuth app verification + a CASA assessment (weeks, external). Owner-only testing-mode works now; **start verification at M1** so it lands by M7. Blocks non-owner production use only.
- **Embedding dim migration (D5):** if the chosen model is not 1536-dim, the pinned `vector(1536)` + HNSW index need a migration early (M1); doing it after data exists is costly. Resolve in M1 before any embedding is written.
- **Local model quality:** Ollama synthesis/embedding quality (M1) and routing accuracy (M2) may trail the production Anthropic path; the eval harness (M6) measures the gap and the inference chokepoint makes the provider a one-line swap. Do not hard-code Ollama assumptions into the brain schema or tool contracts.
- **Synthesis cost/latency at backfill scale (M3):** full-history backfill runs synthesis (LLM) per episode; the two-phase cold-start + `Workspace.dailySynthesisBudget` gate (F3) bound it. Watch the budget circuit on backfill.
- **UI scope (M5 is XL):** the product surface is the largest single milestone; it may split into M5a (shell + auth + browser connect) and M5b (feed + query + brain view + health). The M5 doc carries the split recommendation.
- **Privacy regression surface widens (M1/M3/M5):** every new durable writer and every UI read is a place a raw body/subject/name could leak. The durable-write privacy assertion (M1) must be a reusable test gate that M3/M4/M5 also run, and the privacy/security review lens is mandatory on each.
- **pg-boss vs the existing scheduler assumptions (M3):** D2 is a starting assumption; if pause/resume plumbing gets heavy, Inngest is the documented pivot (carried from foundation-lift).

## 4. MVP-0 done = M1-M6 in the epic; M7 = go-live; M8/M9 = post-live

The `epic/mvp0-build -> main` PR is the human gate. M1-M6 (all merged) deliver the product a founder can use end-to-end on local/dev parity (Ollama + emulator); M7 swaps in production providers and the verified OAuth app for go-live. The north-star activation moment (product.md): connect -> a grounded, cited recent-window answer in minutes, then the full cross-source/temporal/entity brain after backfill.

M8 and M9 were added after the first real local end-to-end test of the merged epic. M8 hardens the gaps that real use surfaced; M9 integrates the cofounder's properly-built UI. Both are independent of M7 (either order), but M8's connection-lifecycle + router fixes and M9's UI swap should land before a non-owner uses the deployed app.
