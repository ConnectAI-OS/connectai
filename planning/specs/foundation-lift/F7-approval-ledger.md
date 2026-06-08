# F7: Approval Gate + Hashed Ledger

> Stage F7 of the cobrain-os foundation-lift. Ports the hardened approval-gate **mechanism** and the
> hashed audit-chain **mechanism** from the crew-workforce (predecessor) runtime onto connectai's
> `ProposedAction` + `ActionLedgerEntry` substrate, severing the Run/RunStep coupling. Delivers the
> MVP-0 "small 2-action approval-gated path": an insight drafts an action, the owner approves (or
> edits) with one tap, the act path executes EXACTLY once, and a hash-chained `ActionLedgerEntry`
> row is written. No em dashes in prose (CLAUDE.md). This stage is server-side; the gate is the
> SR-4 enforcement point ("nothing mutating happens without approval").

## Objective

Stand up ConnectAI's approval gate + integrity ledger:

1. An **approval/proposal service** (`apps/api`) that reimplements predecessor's `withRequiresApprovalGate`
   on `ProposedAction`. The gate is idempotent on the proposal id, status-guarded, fail-closed,
   cross-tenant-checked, and TTL-bounded with an expiry sweep. ConnectAI's `ProposedAction` is a
   **better substrate** than predecessor's `ReviewItem` because it already carries `EDITED` and an
   `editedPayload` column: an APPROVED proposal executes `draftPayload`, an EDITED proposal executes
   `editedPayload`. Both terminate at `EXECUTED`.

2. **First-class resume.** Unlike predecessor (whose resume was a follow-up: the LLM re-dispatched the
   same RunStep and the gate passed through on second sight), connectai re-drives the **act step**
   exactly once on the approve/edit decision, substituting `editedPayload` for `draftPayload` when
   the state is `EDITED`. The decision endpoint is the sole driver; double-clicks and retries are
   idempotent.

3. A `@connectai/database` **`computeIntegrityHash`** helper (port predecessor's `canonicalize` + the exact
   `sha256` chain formula), a **chain-verify** routine (port the `cron-audit-integrity` walker), and
   a **per-workspace advisory lock** around ledger appends so concurrent same-workspace writes
   cannot fork the chain. ConnectAI's `ActionLedgerEntry` already has `prevHash`/`integrityHash` and an
   append-only DB trigger but **NO serialization** yet: that is the critical gap this stage closes.

4. Wire the **audit stage of the F6 tool bus** to write the hashed ledger row on the act path.

**Scope cut for MVP (deliberate):** SKIP predecessor's two-phase outbox (PENDING -> CONFIRMED via
`audit_finalize`) and the SECURITY DEFINER role split (`audit_writer` / `predecessor_app`). In connectai the
loop is the sole writer of `ActionLedgerEntry`, so a single inline CONFIRMED hashed write under the
advisory lock + the verifier is sufficient. The two-phase outbox is a post-MVP hardening (see Risks).

## Depends on

- **F5 (act path)** - the connector act surface (Gmail/Calendar send/create) that the gate executes
  exactly once on approval. F5 owns the side-effecting call; F7 owns the gate and the ledger write
  that wraps it.
- **F6 (tool/query bus)** - after F6 the tool bus has approval + audit seams. F7 fills them: the
  approval seam routes act-class tool calls through the gate; the audit seam writes the hashed
  `ActionLedgerEntry` row. F7 must not re-invent the bus dispatch; it plugs into the F6 seam points.
- **F1 (`@connectai/database`)** - `ProposedAction`, `ActionLedgerEntry`, `ProposedActionState`,
  `ActionOutcome`, `User`, `Workspace`, `Connection` already exist (`schema.prisma:495,528,109,118`).
  The append-only trigger `action_ledger_append_only` already ships in the init migration
  (`migrations/20260601192432_init/migration.sql:609-617`). F7 reconciles/keeps it.

## Source files to lift

All sources are READ-ONLY reference (`crew-workforce` predecessor codebase). NEVER modify them. Port the
MECHANISM, not the Run/RunStep coupling.

| source | what to lift | verdict |
|--------|--------------|---------|
| `crew-workforce/agent-runtime-service/apps/api/src/dispatch/approval.ts` | `withRequiresApprovalGate`: idempotent on `ReviewItem.runStepId @unique`; status-guarded run flip via `updateMany` (count==0 rolls back); fail-CLOSED on every read/predicate error (returns AWAITING_APPROVAL, never fail-open); cross-tenant FK quartet check inside the tx (re-read Run, assert `workspaceId`/`workerId` match envelope); TTL via `APPROVAL_TTL_MS` + `expiresAt`; P2002 unique-race re-query. The existing/APPROVED/REJECTED/EXPIRED/PENDING decision branches. | **PORT the mechanism.** Remap `ReviewItem.runStepId @unique` -> `ProposedAction.id` (the natural idempotency key; also `insightId @unique`). Drop the Run flip + RunStep coupling. Keep fail-closed, status-guard, cross-tenant check, TTL. |
| `crew-workforce/agent-runtime-service/apps/api/src/dispatch/audit.ts` | `canonicalize` (sorted-key JSON `sortReplacer`), `sha256`, the chain formula (see audit_finalize SQL below), the two-phase `insertPendingAuditRow` / `finalizeAuditRow` split, the `withAudit` middleware shape (input hash before, output hash after, finalize on success AND on throw). | **PORT `canonicalize` + `sha256` + the chain formula verbatim** into `computeIntegrityHash`. **DROP the two-phase PENDING/CONFIRMED split** (`insertPendingAuditRow`, `finalizeAuditRow`, `audit_finalize`, ORPHAN sweep, synthetic `chainHash:''` markers) for MVP: connectai does one inline CONFIRMED write. Keep the `withAudit` "hash input, run, hash output, write on success-or-throw" SHAPE. |
| `crew-workforce/packages/database/prisma/migrations/20260504220000_repair_audit_finalize_function/migration.sql` | The exact chain formula: `chainHash = SHA256( coalesce(prevChainHash,'') ‖ inputHash ‖ coalesce(outputHash,'') ‖ ts_iso )`; the `pg_advisory_xact_lock(hashtext(workspaceId))` per-workspace serialization (lines 81); the chain-head selector (`ORDER BY confirmedAt DESC NULLS LAST, id DESC LIMIT 1`); the `auditlog_no_post_confirm` append-only trigger (lines 128-148). | **PORT the formula + the advisory-lock serialization.** ConnectAI computes the hash in **TypeScript** (`computeIntegrityHash`), not a Postgres SECURITY DEFINER function, but takes the SAME `pg_advisory_xact_lock(hashtext(workspaceId))` around the read-head + append. The append-only trigger already exists in connectai (reconcile). |
| `crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-audit-integrity.ts` | `computeChainHash` (the byte-for-byte verifier formula: `sha256((prev??'') + inputHash + (output??'') + ts.toISOString())`); `checkWorkspaceChain` walker (walk in chain order, recompute per row, compare to stored hash, MATCH/DIVERGE; collect divergent row ids, do not abort the walk; only advance watermark on zero divergences). | **PORT the verifier.** Walk `ActionLedgerEntry` per workspace in `createdAt ASC, id ASC` order, recompute `integrityHash` per row from `prevHash` + the row's canonical material, compare to stored. Drop the `AuditChainWatermark`, pagination cursor, and ORPHAN concerns for MVP (a simple full-walk verify is enough at MVP volume). |
| `crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-sweep-expired-reviews.ts` | The TTL expiry sweep: outer `prisma.$transaction` + `pg_try_advisory_xact_lock(hashtext('<lock-key>'))` (two-replica safety); `findMany` PENDING rows past `expiresAt`; per-row CAS `updateMany` on `(id, status=PENDING)` so an operator decision between find and flip wins; follow-through terminal on the parent. | **PORT the sweep** onto `ProposedAction`: flip `PENDING` rows past TTL to `REJECTED` (or a terminal expiry state, see Adaptation). CAS on `(id, state=PENDING)`. No Run to terminate; the proposal itself is the terminal unit. |
| `crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-reap.ts` | The advisory-xact-lock + outer-tx replica-safety pattern (lock key, `pg_try_advisory_xact_lock`, auto-release on commit, per-row writes on the lock-holding tx). | **REFERENCE** for the sweep + the append lock idiom. Do not lift wholesale; connectai has no worker-heartbeat reaper. |
| `crew-workforce/packages/database/prisma/schema.prisma` (`model ReviewItem` ~L4107, `enum ReviewStatus` ~L4218, `enum ReviewItemKind` ~L4187) | The decision-record shape: `status` default PENDING, `decidedBy`/`decidedAt`/`decisionNote`, `expiresAt`, partial index `(expiresAt) WHERE status='PENDING'`. | **REFERENCE only.** ConnectAI already has the equivalent columns on `ProposedAction` (`state`, `approvedByUserId`, `decidedAt`, `executedAt`). Do NOT add a `ReviewItem` model. Optionally add the partial expiry index (see Adaptation). |

## Target files in connectai

Worktree root: `/home/thor/repos/cobrain-os/.worktrees/foundation-lift`. The approval/proposal
service lives in `apps/api` (existing layout: `src/{routes,controllers,transport,application}`);
the hash + verify + lock helpers live in `@connectai/database` (`packages/database/src`).

| target | from source | notes |
|--------|-------------|-------|
| `packages/database/src/ledger/integrity.ts` | `audit.ts` `canonicalize`/`sha256` + the audit_finalize SQL formula | **NEW.** Export `canonicalize(v): string` (sorted-key JSON, verbatim `sortReplacer`), `sha256(s): string`, and `computeIntegrityHash({ prevHash, inputSummary, bodySnapshot, outcome, actionType, ts }): string` computing `sha256((prevHash ?? '') + canonicalize(material))` where `material` is the canonical, redaction-safe row content. Pin the exact concatenation order in a doc-comment so the verifier matches byte-for-byte. |
| `packages/database/src/ledger/append.ts` | `audit.ts` `withAudit` write half + audit_finalize advisory-lock | **NEW.** `appendLedgerEntry(tx, { workspaceId, connectionId, proposedActionId, approvedByUserId, actor, actionType, inputSummary, bodySnapshot, outcome, outcomeDetail, screenshotRef })`. Inside a `prisma.$transaction`: `SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))`, read chain head (`ORDER BY createdAt DESC, id DESC LIMIT 1` for that workspace), set `prevHash = head?.integrityHash ?? null`, compute `integrityHash` via `computeIntegrityHash`, `create` the row. The lock auto-releases on commit. MUST run on the lock-holding tx connection. |
| `packages/database/src/ledger/verify.ts` | `cron-audit-integrity.ts` `checkWorkspaceChain` + `computeChainHash` | **NEW.** `verifyWorkspaceChain(workspaceId): { outcome: 'MATCH'\|'DIVERGE'\|'EMPTY'; divergentRowIds: string[] }`. Walk `ActionLedgerEntry` for the workspace in `createdAt ASC, id ASC`, recompute each `integrityHash` from running `prevHash`, compare to stored. Collect divergent ids; do not abort on first divergence. |
| `packages/database/src/ledger/index.ts` | (new) | Barrel re-exporting the three above. |
| `packages/database/src/index.ts` | (edit) | Add `export * from './ledger/index.js'` so `@connectai/database` exposes the helpers. |
| `apps/api/src/application/approval/gate.ts` | `approval.ts` `withRequiresApprovalGate` | **NEW.** `enforceApprovalGate(proposedActionId)` - the fail-closed, status-guarded, cross-tenant-checked gate over `ProposedAction`. Returns AWAITING / APPROVED-proceed / REJECTED / EXPIRED outcomes. |
| `apps/api/src/application/approval/decide.ts` | (new; resume is connectai-first-class) | **NEW.** `decideProposal({ proposedActionId, decision: 'APPROVE'\|'EDIT'\|'REJECT', editedPayload?, userId })` - the decision endpoint. On APPROVE/EDIT, CAS `PENDING -> APPROVED\|EDITED`, then drive the act step exactly once (substituting `editedPayload` for `draftPayload` when EDITED), write the ledger row, CAS to `EXECUTED`. Idempotent on re-entry. |
| `apps/api/src/application/approval/resume.ts` | (new) | **NEW.** `resumeExecution(proposedAction)` - re-drives the F5 act path exactly once, guarded by a CAS on `state` so a double-decision cannot double-execute. Calls `appendLedgerEntry` inside the same tx as the `EXECUTED` flip. |
| `apps/api/src/controllers/proposals.controller.ts` (+ route) | (new) | **NEW.** `POST /proposals/:id/decision` -> `decideProposal`. `userId` bound from the verified session (SR-1), never client-supplied. |
| `apps/api/src/application/approval/sweep-expired.ts` | `cron-sweep-expired-reviews.ts` | **NEW.** `sweepExpiredProposals(now)` - advisory-xact-lock'd batch flip of `PENDING` proposals past TTL to the terminal expiry state. Wire to a scheduler later; the function is the unit. |
| `apps/api/src/application/approval/constants.ts` | `approval.ts` `APPROVAL_TTL_MS` | **NEW.** `APPROVAL_TTL_MS` (default 7 days, matching predecessor) + lock-key constants. |
| `packages/database/prisma/schema.prisma` | (edit, optional) | Add `decidedAt` is present; optionally add `expiresAt DateTime?` to `ProposedAction` + a partial index `(expiresAt) WHERE state='PENDING'` for the sweep (see Adaptation). If `expiresAt` is added, generate a migration. |
| `packages/database/prisma/migrations/<ts>_*/migration.sql` | (generated, only if schema changes) | Reconcile the existing `action_ledger_append_only` trigger; add `expiresAt` + partial index if adopted. |

## Implementation steps

1. **Integrity helper (`@connectai/database`).** Create `src/ledger/integrity.ts`. Port `canonicalize`
   + `sortReplacer` + `sha256` verbatim from `audit.ts`. Write `computeIntegrityHash` so the hashed
   material is the canonical, **redaction-safe** content of the row (`actionType`, `inputSummary`,
   `bodySnapshot` - which is already the redacted sentinel per privacy rule §4 - `outcome`,
   `createdAt` ISO). Concatenation order: `(prevHash ?? '') + canonicalize({ ...material })`. Document
   the exact order; the verifier depends on it.

2. **Append-under-lock (`@connectai/database`).** Create `src/ledger/append.ts`. `appendLedgerEntry`
   takes a `Prisma.TransactionClient` (caller owns the tx). First statement:
   `SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))` (raw). Then read the workspace chain head
   (`findFirst` ordered `createdAt DESC, id DESC`), set `prevHash`, compute `integrityHash`, `create`
   the row. The append-only trigger guarantees the row is immutable post-write.

3. **Verifier (`@connectai/database`).** Create `src/ledger/verify.ts`. Port `checkWorkspaceChain`'s
   recompute-and-compare loop onto `ActionLedgerEntry`, walking `createdAt ASC, id ASC`, threading
   `prevHash` across rows. Collect divergent row ids; do not abort. Return `MATCH`/`DIVERGE`/`EMPTY`.

4. **Barrel + package export.** `src/ledger/index.ts` re-exports; add `export * from './ledger/index.js'`
   to `packages/database/src/index.ts`.

5. **Approval gate (`apps/api`).** Create `application/approval/gate.ts`. Port the decision-branch
   ladder from `withRequiresApprovalGate`, remapped to `ProposedActionState`:
   - load `ProposedAction` by id (the idempotency key);
   - **fail-closed** wrap every DB read in try/catch -> return AWAITING (never throw out, never
     fail-open);
   - **cross-tenant check:** assert the proposal's `workspaceId` matches the caller's session
     workspace (SR-1/SR-3); a mismatch is a hard reject, logged;
   - branch on `state`: `APPROVED`/`EDITED` -> proceed; `REJECTED` -> terminal reject; `EXECUTED` ->
     idempotent no-op (already done); `PENDING` -> AWAITING.

6. **Decision + resume (`apps/api`).** Create `decide.ts` + `resume.ts`. `decideProposal`:
   - **CAS** `updateMany` on `(id, state=PENDING)` -> `APPROVED` (or `EDITED` with `editedPayload`
     set), stamping `approvedByUserId` (from session, SR-1) + `decidedAt`. If `count===0` the
     proposal was already decided/swept: re-enter idempotently (read current state, return its
     terminal result; do NOT execute again).
   - on a winning CAS, call `resumeExecution` exactly once. `resumeExecution` re-drives the F5 act
     step, substituting `editedPayload` for `draftPayload` when `state==='EDITED'`. Inside one tx:
     run the act call, `appendLedgerEntry` with the outcome, then CAS `state -> EXECUTED` +
     `executedAt` + `actionLedgerEntryId`. A second concurrent decision loses the EXECUTED CAS and
     no-ops.
   - REJECT path: CAS `PENDING -> REJECTED` + `decidedAt`; no act, no ledger row; terminal.

7. **Wire the F6 audit seam.** In the F6 tool bus, the act-class dispatch path calls
   `resumeExecution`'s ledger write (`appendLedgerEntry`) as its audit stage. Input is the act
   payload (redacted), output is the act outcome (`SUCCESS`/`FAILED`/`PARTIAL` -> `ActionOutcome`).
   On a thrown act error, still write a `FAILED` ledger row (mirror predecessor's finalize-on-throw) so the
   chain records the attempt, then surface the error.

8. **TTL sweep (`apps/api`).** Create `sweep-expired.ts` porting `runCronSweepExpiredReviews`:
   outer `prisma.$transaction` + `pg_try_advisory_xact_lock(hashtext('cobrain-sweep-expired-proposals'))`,
   `findMany` PENDING past `expiresAt`, per-row CAS flip to the terminal expiry state. If `expiresAt`
   is not adopted, derive the cutoff from `createdAt + APPROVAL_TTL_MS` instead (see Adaptation).

9. **Controller + route.** `POST /proposals/:id/decision` bound to `decideProposal`; `userId` from
   the verified session only.

10. **Reconcile the trigger.** Confirm `action_ledger_append_only`
    (`migrations/20260601192432_init/migration.sql:609-617`) is intact; keep it. It is connectai's
    append-only guard (the predecessor `auditlog_no_post_confirm` analog). No new trigger needed.

11. **Validate** on a throwaway pgvector DB with the concurrent-write + chain-verify tests (see brief).

## Adaptation / coupling to sever

- **Substrate swap: `ReviewItem` -> `ProposedAction`.** Do NOT add a `ReviewItem` model. ConnectAI's
  `ProposedAction` already carries the full decision record: `state` (the `ProposedActionState`
  machine), `approvedByUserId`, `decidedAt`, `executedAt`, `draftPayload`/`editedPayload`,
  `actionLedgerEntryId`. The idempotency key is `ProposedAction.id` (and `insightId @unique` is a
  secondary natural key: one proposal per insight in MVP-0).
- **`EDITED` is a first-class branch.** predecessor's `ReviewStatus` had no EDITED. ConnectAI does: an
  `APPROVED` proposal executes `draftPayload`; an `EDITED` proposal executes `editedPayload`. The
  resume path picks the payload off `state`. This is the better substrate the brief calls out.
- **First-class resume (vs predecessor's deferred resume).** predecessor's resume was a follow-up: the gate only
  passed through on the LLM's next dispatch of the same RunStep. ConnectAI's decision endpoint **drives
  the act step itself**, exactly once, via the EXECUTED CAS. There is no LLM re-dispatch loop to
  re-engage; the owner's tap is the resume trigger.
- **Sever the Run/RunStep coupling.** Drop everything keyed on `Run`/`RunStep`: the
  `run.updateMany` AWAITING_INPUT flip, the `runStepId @unique`, the FK quartet over Run+RunStep, the
  empty-`runStepId` DISPATCH_INFRA_FAILURE guard, the `APPROVAL_GATE_BYPASS` env hatch (connectai has no
  dispatcher bypass need at MVP). The cross-tenant check survives but simplifies to "proposal
  `workspaceId` == session workspace".
- **CRITICAL: add per-workspace serialization to the ledger append.** ConnectAI's `ActionLedgerEntry`
  has `prevHash`/`integrityHash` but **NO serialization** today. Two concurrent appends in the same
  workspace would both read the same chain head and write two rows with the same `prevHash`, forking
  the chain. Port predecessor's `pg_advisory_xact_lock(hashtext(workspaceId))` (audit_finalize SQL line 81):
  take it inside the append tx, before reading the head. This is the load-bearing fix.
- **Hash in TypeScript, not SECURITY DEFINER.** predecessor computed the chain hash inside the
  `audit_finalize` Postgres function (a role-split requirement). ConnectAI's loop is the sole writer, so
  compute the hash in `computeIntegrityHash` (TS) and write inline. Keep the **formula** identical in
  spirit (prev ‖ canonical-material), but connectai's material is the `ActionLedgerEntry` row content,
  not predecessor's `inputHash ‖ outputHash ‖ ts`. Pin the formula once; the verifier mirrors it exactly.
- **SKIP the two-phase outbox.** No PENDING -> CONFIRMED, no `audit_finalize`, no ORPHAN sweep, no
  synthetic `chainHash:''` markers, no `AuditChainWatermark`. One inline CONFIRMED hashed write under
  the lock + the full-walk verifier. (The two-phase split exists in predecessor to survive a crash between
  the side-effect and the audit write; for MVP connectai accepts the simpler single-write and notes the
  gap in Risks.)
- **Append-only trigger already exists.** Keep `cobrain_action_ledger_append_only` /
  `action_ledger_append_only` (init migration). It is the analog of predecessor's `auditlog_no_post_confirm`
  but simpler: connectai has no CONFIRMED-vs-PENDING distinction, so it blocks ALL UPDATE/DELETE on
  `ActionLedgerEntry` unconditionally. Do not weaken it.
- **TTL terminal state.** ConnectAI's `ProposedActionState` has no `EXPIRED` member. Two options for the
  sweep's terminal: (a) reuse `REJECTED` (semantically "owner did not approve in time"; zero schema
  change; recommended for MVP), or (b) add an `EXPIRED` enum member (cleaner forensics; additive enum
  change + migration). Pick (a) for MVP unless the loop needs to distinguish operator-reject from
  timeout. Document the choice.
- **`expiresAt` column (optional).** `ProposedAction` has no `expiresAt`. Either add it (+ partial
  index `(expiresAt) WHERE state='PENDING'`, mirroring predecessor's `ReviewItem` partial index) or derive
  the cutoff from `createdAt + APPROVAL_TTL_MS` in the sweep query. Adding the column is the cleaner
  long-term shape; deriving avoids a migration. Recommend deriving for MVP, note the column as the
  upgrade.
- **Redaction at the ledger boundary (privacy §4).** `inputSummary`/`bodySnapshot` MUST be the
  redacted sentinel for customer-communication sends, never the real body. The hash is computed over
  the redacted material, so the chain integrity covers what is actually stored, not the raw body.

## Acceptance criteria

- **2-action approval-gated path (the MVP-0 target).** An insight drafts a `ProposedAction` (state
  PENDING). The gate holds it (AWAITING). The owner approves via `POST /proposals/:id/decision`. The
  F5 act step executes **EXACTLY once**, a hash-chained `ActionLedgerEntry` row is written
  (`prevHash` = prior row's `integrityHash`, `integrityHash` = `computeIntegrityHash(...)`), and the
  proposal flips to `EXECUTED` with `executedAt` + `actionLedgerEntryId` set. Repeat for a second
  action; the second ledger row's `prevHash` equals the first row's `integrityHash`.
- **EDIT path.** An owner edits then approves: the act executes `editedPayload` (not `draftPayload`),
  state ends `EXECUTED`, the ledger row records the edited (redacted) material.
- **Resume idempotency.** Two concurrent `POST .../decision` (or a double-click) on the same PENDING
  proposal result in exactly one act execution and exactly one ledger row; the loser CAS no-ops. A
  decision on an already-`EXECUTED` proposal is a no-op returning the prior outcome.
- **Chain-verify passes.** `verifyWorkspaceChain(ws)` returns `MATCH` after a sequence of appends;
  manually mutating a stored `integrityHash` (bypassing the trigger, e.g. superuser) makes the
  verifier return `DIVERGE` with the tampered row id.
- **Concurrent same-workspace writes do not fork the chain.** N parallel `appendLedgerEntry` calls in
  one workspace produce a strict linear chain (each `prevHash` matches exactly one prior
  `integrityHash`, no two rows share a `prevHash`), because the advisory lock serializes them.
  Without the lock the test forks; with it, it does not.
- **Reject path terminal.** A rejected proposal flips `PENDING -> REJECTED`, writes no ledger row,
  executes no act, and stays terminal (a later decision call no-ops).
- **Expire path terminal.** `sweepExpiredProposals` flips PENDING proposals past TTL to the terminal
  expiry state via CAS; an operator decision arriving between find and flip wins (the CAS sees the
  row already moved and no-ops). Expired proposals never execute.
- **Fail-closed.** A forced DB read error in the gate returns AWAITING (gate held), never proceeds.
- **Append-only enforced.** Any UPDATE/DELETE on `ActionLedgerEntry` raises the trigger exception.
- **Cross-tenant rejected.** A decision call whose session workspace differs from the proposal's
  `workspaceId` is rejected; no act, no ledger row.
- **TS + typecheck clean.** `@connectai/database` and `apps/api` typecheck; ledger helpers are exported
  from the package root.

## Review focus

- **Correctness / idempotency.** The EXECUTED CAS is the exactly-once guarantee: confirm the act call
  + ledger write + EXECUTED flip are in ONE tx and that a lost CAS cannot leave a half-executed
  proposal (act ran but state not flipped) or a double-execute. Confirm the decision endpoint is
  idempotent on re-entry (already-decided / already-executed paths return the prior outcome without
  re-acting). Confirm finalize-on-throw writes a `FAILED` ledger row.
- **Race conditions (primary).** The per-workspace `pg_advisory_xact_lock(hashtext(workspaceId))` MUST
  wrap read-head + append in the SAME tx (xact lock auto-releases on commit; a separate-connection
  read would bypass it). The sweep's `pg_try_advisory_xact_lock` gives two-replica safety. The
  decision CAS races (operator vs operator, operator vs sweep) resolve to operator-wins / first-wins.
- **Security: cross-tenant + integrity.** `workspaceId` on the proposal is checked against the session
  workspace (SR-1/SR-3), never trusted from the request body. `approvedByUserId` is session-bound. The
  hash covers the redacted material (privacy §4) so integrity and redaction compose. The append-only
  trigger is intact and unconditional.
- **Data integrity.** `prevHash` chaining is strictly linear per workspace; the verifier formula is
  byte-for-byte identical to the append formula (same `canonicalize`, same concatenation order, same
  ISO timestamp rendering). No `ts`/`createdAt` ambiguity (use the stored `createdAt`, rendered once).
- **TS.** `import type` discipline, ESM `.js` import extensions matching `@connectai/database`, no `@/`
  aliases leaked from predecessor, strict mode clean, `Prisma.TransactionClient` typing on the tx-taking
  helpers.

## Risks / open questions

- **Single-write vs two-phase crash window.** SKIPPING the two-phase outbox means a crash *between*
  the F5 side-effect and the inline ledger write loses the audit row for that one act (the side-effect
  happened, the ledger does not record it). predecessor's PENDING -> CONFIRMED split closes this. For MVP the
  window is small (same tx wraps act + ledger where the act is a single DB-adjacent call) and the
  verifier surfaces nothing because the row simply never existed. Flag the two-phase outbox as the
  first post-MVP hardening if act calls become long-running external sends.
- **Act-inside-tx duration.** Wrapping an external F5 send (Gmail/Calendar) inside the same tx as the
  ledger write + EXECUTED flip holds the advisory lock for the send's duration, serializing all
  appends in that workspace behind one in-flight send. At MVP single-user / low-concurrency volume
  this is fine; if act latency grows, split the side-effect out of the lock (write the ledger row
  AFTER the act returns, under a short lock, accepting the crash window above). Note, do not prematurely
  optimize.
- **TTL terminal-state choice.** Reusing `REJECTED` for expiry conflates owner-reject with timeout in
  `LearningSignal` (the learn stage may want to distinguish "owner said no" from "owner never looked").
  If F8's learning loop needs that distinction, add an `EXPIRED` enum member instead. Decide with the
  F8 owner.
- **`expiresAt` derive-vs-column.** Deriving the cutoff from `createdAt + TTL` avoids a migration but
  cannot use a partial index and full-scans PENDING rows. Fine at MVP volume; add the column + partial
  index if PENDING proposals exceed O(10k).
- **Hash material drift.** `computeIntegrityHash`'s exact field set + order is the chain's contract.
  If a later stage adds a column that should be covered (e.g. `screenshotRef`), changing the formula
  invalidates the verifier against historical rows. Pin the formula and version it explicitly if it
  must change; never silently alter the concatenation.
- **`createdAt` tie-break.** Two rows with the same `createdAt` millisecond must order deterministically
  in the walk (`createdAt ASC, id ASC`); cuid ids are monotonic-ish but not guaranteed time-ordered.
  Confirm the append-order and walk-order agree (the advisory lock makes append-order well-defined;
  ensure the verifier's secondary sort key matches).

## Implementer subagent brief

> Paste-ready. The implementer must NOT run git and must NOT modify the `crew-workforce` reference
> repo (read-only). Work only inside the worktree below. No em dashes in prose/comments (CLAUDE.md).

**Worktree (cwd):** `/home/thor/repos/cobrain-os/.worktrees/foundation-lift`

**Read-only sources (NEVER modify):**
- `/home/thor/repos/crew-workforce/agent-runtime-service/apps/api/src/dispatch/approval.ts`
- `/home/thor/repos/crew-workforce/agent-runtime-service/apps/api/src/dispatch/audit.ts`
- `/home/thor/repos/crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-audit-integrity.ts`
- `/home/thor/repos/crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-sweep-expired-reviews.ts`
- `/home/thor/repos/crew-workforce/agent-runtime-service/apps/api/src/dispatcher/cron-reap.ts` (reference)
- `/home/thor/repos/crew-workforce/packages/database/prisma/migrations/20260504220000_repair_audit_finalize_function/migration.sql`
  (the chain formula, the `pg_advisory_xact_lock(hashtext(workspaceId))` line, the append-only trigger)
- `/home/thor/repos/crew-workforce/packages/database/prisma/schema.prisma`
  (`model ReviewItem` ~L4107, `enum ReviewStatus` ~L4218 - REFERENCE only, do NOT add a ReviewItem model)

**ConnectAI substrate (READ, then build against):**
- `packages/database/prisma/schema.prisma`: `model ProposedAction` (L495), `model ActionLedgerEntry`
  (L528), `enum ProposedActionState` (L109), `enum ActionOutcome` (L118).
- `packages/database/prisma/migrations/20260601192432_init/migration.sql:609-617` - the EXISTING
  `action_ledger_append_only` append-only trigger. KEEP it; do not duplicate or weaken it.
- `packages/database/src/index.ts` - the package barrel (add the ledger export here).
- `apps/api/src/{application,controllers,routes}` - the existing api layout.

**Targets to create / edit:**
- CREATE `packages/database/src/ledger/{integrity.ts,append.ts,verify.ts,index.ts}`
- EDIT `packages/database/src/index.ts` (add `export * from './ledger/index.js'`)
- CREATE `apps/api/src/application/approval/{gate.ts,decide.ts,resume.ts,sweep-expired.ts,constants.ts}`
- CREATE `apps/api/src/controllers/proposals.controller.ts` + the `POST /proposals/:id/decision` route
- EDIT `packages/database/prisma/schema.prisma` ONLY if adopting `expiresAt`/`EXPIRED` (then generate a migration)

**Mechanism to port (not the coupling):**
- `computeIntegrityHash` = `sha256((prevHash ?? '') + canonicalize(material))`; `canonicalize` =
  verbatim sorted-key `JSON.stringify(v, sortReplacer)` from `audit.ts`. Material = the redacted row
  content (`actionType`, `inputSummary`, `bodySnapshot`, `outcome`, `createdAt` ISO). Pin order in a comment.
- `appendLedgerEntry(tx, ...)`: `SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))` -> read head
  (`createdAt DESC, id DESC`) -> set `prevHash` -> compute `integrityHash` -> `create`. Caller owns the tx.
- `verifyWorkspaceChain(ws)`: walk `createdAt ASC, id ASC`, recompute, compare, collect divergent ids,
  do not abort; return `MATCH`/`DIVERGE`/`EMPTY`.
- Gate: idempotency key = `ProposedAction.id`; fail-CLOSED (read errors -> AWAITING); cross-tenant
  check (`workspaceId` == session workspace); branch on `state`.
- Decision/resume: CAS `PENDING -> APPROVED|EDITED` then drive F5 act ONCE (substitute `editedPayload`
  when EDITED), `appendLedgerEntry`, CAS `-> EXECUTED` in ONE tx. Lost CAS no-ops. REJECT writes no ledger row.
- Sweep: `pg_try_advisory_xact_lock(hashtext('cobrain-sweep-expired-proposals'))`, CAS PENDING-past-TTL
  to terminal (reuse `REJECTED` for MVP unless adding `EXPIRED`).
- DROP: Run/RunStep flips, `runStepId @unique`, `APPROVAL_GATE_BYPASS`, two-phase PENDING/CONFIRMED,
  `audit_finalize`, ORPHAN sweep, synthetic markers, `AuditChainWatermark`, SECURITY DEFINER role split.

**Validate commands (run from worktree root; NO git):**
```bash
# 1. throwaway pgvector Postgres for migration + concurrency tests (separate port/name; auto-removed)
docker run -d --rm --name cobrain-f7-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=connectai_f7 -p 55437:5432 pgvector/pgvector:pg16
until docker exec cobrain-f7-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:55437/connectai_f7'

# 2. apply schema (init migration carries the append-only trigger); add F7 migration only if expiresAt/EXPIRED adopted
npm run db:migrate -w @connectai/database
npm run db:generate -w @connectai/database

# 3. typecheck both packages
npm install
npm run typecheck -w @connectai/database
npm run typecheck -w @connectai/api   # or the apps/api workspace name

# 4. run the F7 tests (write these as part of the stage):
#    - chain-verify: append a sequence, verifyWorkspaceChain -> MATCH; mutate a stored hash (raw SQL,
#      session-replication-role=replica to bypass the trigger) -> DIVERGE with the row id.
#    - concurrent-write: fire N parallel appendLedgerEntry in one workspace; assert a strict linear
#      chain (no two rows share a prevHash; each prevHash matches exactly one prior integrityHash).
#      Assert the same test forks WITHOUT the advisory lock (temporarily remove it) to prove the lock load-bears.
#    - exactly-once: two concurrent decision calls on one PENDING proposal -> one EXECUTED, one ledger row.
#    - append-only: UPDATE/DELETE on ActionLedgerEntry raises the trigger exception.
npm run test -w @connectai/database
npm run test -w @connectai/api

# 5. teardown
docker rm -f cobrain-f7-pg
```
**Done when:** both packages typecheck; the chain-verify test passes (MATCH on clean, DIVERGE on
tamper); the concurrent-write test produces a non-forked linear chain WITH the lock and demonstrably
forks WITHOUT it; the exactly-once decision test yields one execution + one ledger row; the
append-only trigger rejects mutation; the 2-action path drafts -> awaits -> approves -> executes once
-> writes a chained row; reject/expire paths are terminal. Report results; do NOT commit or run any git command.
