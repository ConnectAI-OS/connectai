# M8: Post-live hardening (gaps surfaced by the first real end-to-end test)

> Milestone M8 of the cobrain-os MVP-0 build (`epic/mvp0-build`). Self-contained: a fresh session can build an implementer subagent prompt from the "Implementer subagent brief" at the bottom with no other context. No em dashes (CLAUDE.md); use commas, colons, periods, or parentheses. The binding privacy rule (`.claude/rules/database.md`) governs every change here. The only writes happen inside `apps/web`, `apps/api`, `apps/loop-svc`, `packages/connections`, `packages/database`, and `scripts/dev`.

## Why this milestone exists

On 2026-06-02 we ran the FIRST genuine local end-to-end test of the merged epic against a real connected Google account (a real Gmail mailbox + real OAuth, not the hermetic fixtures). The core loop worked on real data: connect, ingest (100 real threads through the M1 synthesis pipeline, 0 forbidden fields durable), the M4 insight pass (67 read-only cards), a grounded cited query, and a REAL Gmail send via insight, drafted action, one-tap approve, hash-chained redacted ledger, plus the M6 health detect, degrade-honestly, recover loop.

The live run surfaced a cluster of real defects and gaps that the hermetic test suite did not catch (because the suite stubs the LLM, the connector transports, and the OAuth round-trip, and seeds routing). M8 bundles those fixes. One of them, the `ingest-calendar` connector-key bug, already landed (PR #41); the rest are scoped here.

M8 is the place to harden the MVP-0 product against what real use revealed before (or alongside) M7 go-live.

## Depends on

- **Merge order:** M8 branches off the CURRENT `epic/mvp0-build` tip (it touches surfaces from M2, M3, M5, M6). It depends on M1 through M6 being merged (they are). M8 is INDEPENDENT of M7 (productionize): the two can proceed in either order, but the M8 connection-lifecycle and router fixes should land before a non-owner ever uses the deployed app.
- **Decisions inherited:** D1 (1 user = 1 workspace, session-derived `workspaceId`), D3 (derived-durable / raw-ephemeral, BINDING), D4 (local-first dev parity). UI/agent parity (`PLAN.md` section 2): every UI mutation maps to an api/tool-bus path, which directly drives the disconnect work item below.

## The findings (work items)

Each item lists: severity, where it was observed, root cause, and the fix. Severity is the M8 build priority, not a runtime severity.

### M8-1 [HIGH, correctness/robustness] Query router leaks a raw tool-validation error into the answer

- **Observed:** a live `/query` ("anything about account security?") routed (via the local model) to `find_stale` with an invalid `staleKind`; the tool input failed validation, and the router put the raw zod error array (`[{"code":"invalid_value", ... "staleKind" ... expected one of COLD_LEAD|OVERDUE|UNANSWERED}]`) into the answer field, then declined `no-grounding`.
- **Root cause:** `apps/api/src/application/services/query/router.ts` composes/returns the dispatched tool result without distinguishing a tool-execution AppError (notably the `RUNTIME_ERROR_INVALID_TOOL_INPUT` the M5b dispatch validation returns) from a real tool result. A failed dispatch result is stringified into the answer instead of being handled.
- **Fix:** when a dispatched tool returns an AppError (validation or otherwise), the router MUST NOT surface the raw error text. It should drop that tool result and either (a) re-plan once (re-classify with the failed-tool feedback, bounded by the existing step budget) or (b) cleanly decline with the typed texture (no-grounding / coverage / stale), never a raw error dump. The deterministic faithfulness gate already guarantees no fabrication; this closes the symmetric gap (no raw-error leakage). The seeded eval never exercises a real-model invalid plan, so add a router unit test that feeds an invalid tool plan (or a dispatch that returns `INVALID_TOOL_INPUT`) and asserts the answer contains NO raw error string and the outcome is a clean decline (or a successful re-plan).

### M8-2 [HIGH, product/correctness] The health pass is detect-only and cannot self-heal an ACTION_REQUIRED connection

- **Observed:** after the M6 health pass flipped a connection to `ACTION_REQUIRED`, re-running the real health pass returned `PROVIDER_ACCOUNT_NOT_READY` for both providers and left the status unchanged. A connection flipped to `ACTION_REQUIRED` never auto-recovers via the scheduled pass, even when the underlying credential is actually valid again.
- **Root cause:** `apps/api/src/application/services/connections/health-check.ts` builds the connector via `buildServerConnectors`, which requires a READY `ProviderAccount`. Once status is `ACTION_REQUIRED`, the build fails (`PROVIDER_ACCOUNT_NOT_READY`), so `healthCheck()` is never called, the verdict is `ERROR` (keep prior status), and recovery is impossible without an explicit reconnect.
- **Decision + fix (pick and document):** the recovery path SHOULD be reliable and ideally automatic. Recommended: give the health probe a build path that does NOT gate on READY (a probe-only connector build that can attempt a token refresh on an `ACTION_REQUIRED` account), so a credential that has recovered flips back to `READY` on the next pass. If the product intent is reconnect-only recovery (a dead grant truly needs re-auth), then: (a) explicitly document that the health pass is detect-only and recovery is the reconnect (re-OAuth) path, (b) ensure the M6 reconnect reliably flips `ProviderConnection` + `ProviderAccount` + the brain `Connection` to READY (it flips the brain Connection per the M6 follow-up; verify all three), and (c) surface the reconnect prompt prominently in the UI (M5 already renders it). Add a test for whichever path is chosen: either an `ACTION_REQUIRED` account that probes healthy auto-recovers, or a reconnect restores READY across all three rows.

### M8-3 [HIGH, product + agent-parity] No disconnect / remove affordance for a connection

- **Observed:** the UI and API can connect and reconnect but cannot disconnect or remove a connection. The only way to clear a (stale or placeholder) connection during the live test was a direct DB delete.
- **Root cause:** no `DELETE /connections/:provider` (or `:id`) route, no tool-bus path, and no UI control. This violates UI/agent parity (`PLAN.md` section 2): there is a state the owner cannot reach and the agent loop cannot drive.
- **Fix:** add a net-new `DELETE /connections/:provider` (or `:id`) route (`authRequired:true`, session-scoped) that disconnects the source: set `ProviderConnection`/`ProviderAccount` to `NOT_CONNECTED` (or delete the rows), drop the vault credential (`cred_<id>`), best-effort revoke the token at Google, and make an explicit decision on the derived brain (keep the derived knowledge vs purge episodes/chunks/facts for that source). Default recommendation: disconnect drops the credential + connection rows but KEEPS the derived brain (the durable knowledge is derived-only and breadcrumb-grounded; a "remove and forget" purge is a second, explicit action). Mirror it as a tool-bus path (agent parity) and add a Disconnect control to the M5 `ConnectionsPage`/`ConnectionHealth`. Privacy: deleting the vault credential is mandatory on disconnect (no orphaned token). Add tests: disconnect flips status + drops the credential; a workspace cannot disconnect another workspace's connection.

### M8-4 [MEDIUM, dev-ergonomics/correctness] `dev:stack` seeds demo fixtures into the real default workspace

- **Observed:** `dev:stack` auto-runs `db:seed:demo`, which planted a fake GMAIL `ProviderConnection`, demo `BrainFact`s, and a pending `ProposedAction` into `wsp_seed_default`, the same workspace a real in-browser connect uses. The placeholder GMAIL connection collided with the real connect (the real Gmail connect did not replace it cleanly), and the demo brain facts would pollute any real query.
- **Root cause:** `scripts/dev/start-local-stack.sh` runs the demo seed unconditionally against the default workspace.
- **Fix:** make the demo seed OPT-IN (an env flag, e.g. `COBRAIN_SEED_DEMO=1`, default off) OR seed the demo fixtures into a SEPARATE demo workspace (not `wsp_seed_default`), so a real connect on the default workspace starts pristine. Keep the lean seed (workspace + user + connector types + emulator user) always-on. Document the toggle in the stack script header. (The demo seed remains useful for the M5b founder-loop e2e, which should explicitly request it.)

### M8-5 [MEDIUM, correctness] Freshness reads brain `Connection.status`; the health pass leaves it divergent from `ProviderConnection`

- **Observed:** during the forced health failure the gmail brain `Connection` flipped to `ACTION_REQUIRED` but the calendar brain `Connection` stayed `READY`, while both `ProviderConnection` rows were `ACTION_REQUIRED`. `loadFreshness` reads the brain `Connection.status`, so the OAuth-side status and the freshness-surfaced status can diverge per source.
- **Root cause:** `apps/api/src/application/services/connections/health-check.ts` `persistHealth` maps the OAuth-side provider to the brain `Connection` (a join by provider, resolved through `connectorType`), and that join did not match the calendar brain Connection (created by the ingest path with a `connectorTypeId`, keyed `google_calendar`). The two sides can drift.
- **Fix:** make `persistHealth` reliably update the brain `Connection` for every provider it flips (resolve the brain Connection by the same `connectorType` mapping the ingest uses, `gmail` / `google_calendar`), OR make `loadFreshness` read a single authoritative status source consistently. Add a test that a health flip updates BOTH the OAuth-side ProviderConnection/Account AND the brain Connection that freshness reads, for every connected provider.

### M8-6 [LOW, dev-ergonomics] The seeded emulator owner has no password, so the SPA dev-owner sign-in fails first try

- **Observed:** `scripts/dev/seed-emulator-user.ts` calls `createUser({ uid, email })` with no password; the SPA "Sign in as dev owner" (`signInWithEmailAndPassword` with `VITE_DEV_OWNER_PASSWORD`, default `dev-owner-password`) failed with `INVALID_PASSWORD`, and the create-fallback collides with the existing uid. The live test had to set the password out of band.
- **Root cause:** the seed creates the identity without a password credential.
- **Fix:** `seed-emulator-user.ts` creates (or updates) the emulator user WITH a password equal to the SPA default (`dev-owner-password`, env-overridable to match `VITE_DEV_OWNER_PASSWORD`), so the dev-owner login works first try and still resolves to `dev-owner-subject` / `wsp_seed_default`. Idempotent (update the password if the user exists).

### M8-7 [INFO, external precondition] Calendar `events.list` 403 blocks the live cross-source proof

- **Observed:** after the connector-key fix (PR #41, already landed), `ingest-calendar` resolved the connector but Google returned 403 on `events.list`.
- **Root cause:** external. The `calendar.readonly` scope IS requested and granted and the connector/ingest path works (Gmail proves it end to end); the 403 is the Google Calendar API not being enabled in the OAuth client's Google Cloud project.
- **Action (not a code task):** enable the Google Calendar API for the OAuth client's GCP project (a go-live / owner action, related to the M7 OAuth verification work). Once enabled, `npx tsx scripts/dev/ingest-calendar.ts` ingests real events and the cross-source `/query` (citations from both providers) can be proven live. M8 carries this as a documented precondition for the live cross-source acceptance, not a build task. Already done: the connector-key fix (PR #41).

## Source files / current code to extend

| Path | Item | Verdict |
|---|---|---|
| `apps/api/src/application/services/query/router.ts` | M8-1 | Handle a dispatched-tool AppError without surfacing the raw error; re-plan-once or clean decline. |
| `apps/api/src/application/services/connections/health-check.ts` | M8-2, M8-5 | Probe-build that tolerates non-READY (or document reconnect-only); reliably flip the brain Connection per provider. |
| `apps/api/src/routes/connections.ts` + `controllers/connections.controller.ts` | M8-3 | Add the `DELETE /connections/:provider` disconnect route. |
| `packages/connections/src/oauth/*` + vault | M8-3 | Best-effort Google token revoke + drop the vault credential on disconnect. |
| `apps/web/src/features/connections/{ConnectionsPage,ConnectionHealth}.tsx` | M8-3 | Add the Disconnect control. |
| `apps/api/src/openapi/registry.ts` + the web client | M8-3 | Register the disconnect operation; regenerate the web client. |
| `scripts/dev/start-local-stack.sh` + `packages/database/prisma/demo-seed.ts` | M8-4 | Gate the demo seed (opt-in or separate workspace). |
| `apps/api/src/application/services/query/freshness.ts` | M8-5 | Read a single authoritative status, or rely on the health pass keeping the brain Connection in sync. |
| `scripts/dev/seed-emulator-user.ts` | M8-6 | Create/update the emulator user WITH a password. |

## Acceptance criteria

- `npm install` clean; `npm run db:generate -w @connectai/database`; `npx turbo run typecheck` + `lint` + `build` green across workspaces; `npm run openapi` regenerates the web client for the new disconnect route (idempotent re-run).
- **M8-1:** a router test with an invalid tool plan (or a dispatch returning `INVALID_TOOL_INPUT`) produces an answer with NO raw error string, and a clean decline or a successful re-plan; the deterministic faithfulness gate stays green.
- **M8-2:** the chosen recovery path is tested: either an `ACTION_REQUIRED` account that probes healthy auto-recovers to READY via the health pass, or a reconnect flips `ProviderConnection` + `ProviderAccount` + brain `Connection` to READY (all three) and clears the query-time stale flag.
- **M8-3:** `DELETE /connections/:provider` disconnects a source (status flips, vault credential dropped, token revoke attempted), keeps (by default) the derived brain, is session-scoped (a workspace cannot disconnect another's), and is exposed both in the UI and as a tool-bus path. Tested.
- **M8-4:** `dev:stack` with the demo seed OFF (default) leaves `wsp_seed_default` pristine (no demo connection / facts / proposal); the founder-loop e2e explicitly enables the demo seed.
- **M8-5:** a forced health flip updates BOTH the OAuth-side rows AND the brain Connection for every connected provider; `loadFreshness` reflects it consistently. Tested.
- **M8-6:** `dev:stack` then the SPA "Sign in as dev owner" succeeds first try (no out-of-band password step), resolving to `wsp_seed_default`.
- **Live re-validation (manual, owner):** with the Calendar API enabled (M8-7), re-run the live loop: a cross-source `/query` returns citations from both Gmail and Calendar; a disconnect then reconnect round-trips cleanly; the router never leaks a raw error on a real-model misroute.
- Privacy unchanged: no forbidden field reaches a durable row; disconnect drops the vault credential; the durable-write privacy assertion still passes.

## Review focus

- **Privacy (BINDING):** disconnect MUST drop the vault credential (no orphaned token); the brain-retention decision on disconnect is explicit and documented; no raw error or PII leaks into a query answer (M8-1).
- **Tenancy:** the disconnect route is session-scoped; a workspace cannot disconnect or read another's connection; the health-pass brain-Connection update stays workspace-scoped.
- **Agent parity:** disconnect is a tool-bus path, not UI-only (M8-3).
- **Correctness:** the router error-handling change does not suppress a legitimate grounded answer; the health-probe-on-non-READY change does not mis-flip a genuinely dead grant to READY; the freshness status source is single and authoritative.
- **DX:** the demo-seed toggle is clearly documented; the founder-loop e2e still gets its demo fixtures.

## Risks / open questions

- **Health auto-heal vs reconnect-only (M8-2)** is a product decision. Auto-heal is friendlier but a probe-build on a non-READY account must still fail-closed on a genuinely revoked grant (do not loop, do not mask a dead credential as healthy). If unsure, ship reconnect-only with a prominent UI prompt and revisit.
- **Disconnect brain-retention (M8-3):** keep-derived vs purge-on-disconnect is a privacy/product call. Default keep (derived-only, breadcrumb-grounded); offer an explicit "remove and forget" as a separate action if the product wants it.
- **Demo seed (M8-4):** if any other tooling assumes the demo fixtures exist in `wsp_seed_default`, gating the seed may surface that assumption; grep for the demo ids (`pra_demo_board_prep`, `fct_demo_*`, `con_demo_calendar`) before gating.

## Implementer subagent brief

Paste the following to a fresh general-purpose implementer subagent. It works only in the worktree, self-validates with real commands, and does NOT run git.

---

You are implementing **milestone M8 (post-live hardening)** of the cobrain-os MVP-0 build. Work ONLY inside this milestone's worktree. Do NOT run any `git` command. These are the gaps a real local end-to-end test surfaced that the hermetic suite missed; fix them.

**Read first (read-only):** this doc (`planning/specs/mvp0-build/M8-post-live-hardening.md`), `.claude/rules/database.md` (BINDING privacy), `PLAN.md` section 2 (UI/agent parity), and the M2/M3/M5/M6 docs for the surfaces you touch.

**Build (each item has acceptance above):**
1. **M8-1 router error-leak:** in `apps/api/src/application/services/query/router.ts`, stop surfacing a dispatched-tool AppError (especially `RUNTIME_ERROR_INVALID_TOOL_INPUT`) as the answer; drop the failed tool result and re-plan-once (bounded by the existing step budget) or cleanly decline with the typed texture. Add a router unit test (invalid plan / dispatch error -> no raw error string in the answer, clean decline or re-plan).
2. **M8-2 health self-heal:** in `apps/api/src/application/services/connections/health-check.ts`, decide and implement recovery. Recommended: a probe-only connector build that tolerates a non-READY `ProviderAccount` so a recovered credential auto-flips to READY (must still fail-closed on a genuinely revoked grant). Else document reconnect-only and verify the reconnect flips all three status rows. Test the chosen path.
3. **M8-3 disconnect:** add `DELETE /connections/:provider` (`authRequired:true`, session-scoped) that flips status to `NOT_CONNECTED` (or removes the rows), DROPS the vault credential, best-effort revokes the Google token, and KEEPS the derived brain by default. Register it in `openapi/registry.ts`, regenerate the web client, add a Disconnect control to `apps/web/src/features/connections/*`, and expose a tool-bus path (agent parity). Tests: disconnect drops the credential + flips status; cross-workspace denied.
4. **M8-4 demo seed:** gate `db:seed:demo` in `scripts/dev/start-local-stack.sh` behind `COBRAIN_SEED_DEMO=1` (default off) OR seed it into a separate demo workspace; keep the lean seed always-on; document. The M5b founder-loop e2e must explicitly enable the demo seed.
5. **M8-5 freshness/status sync:** make `persistHealth` reliably flip the brain `Connection` for every provider (or make `loadFreshness` read one authoritative status). Test that a health flip updates both the OAuth-side rows and the brain Connection per provider.
6. **M8-6 seed password:** `scripts/dev/seed-emulator-user.ts` creates/updates the emulator user WITH a password (default `dev-owner-password`, env-overridable), idempotent.

**Key rules:** no forbidden field in any durable row; disconnect MUST drop the vault credential; the disconnect route is session-scoped and mirrored as a tool-bus path; no raw error or PII in a query answer; no em dashes in prose/comments. M8-7 (enable the Google Calendar API) is an external owner action, not a code task.

**Validate (paste real output):** `npm install`; `npm run db:generate -w @connectai/database`; `npm run openapi` (+ idempotent re-run); `npx turbo run typecheck lint build`; `npm run test -w @connectai/api` and `-w @connectai/web` (the new router, disconnect, health-recovery, freshness-sync tests); confirm no leftover containers. Report each fix, the validation output, and any product decision you made (health auto-heal vs reconnect-only; disconnect keep-vs-purge).
