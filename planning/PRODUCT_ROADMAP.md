# ConnectAI Product Roadmap

> Versioned release plan for ConnectAI. Date: 2026-05-29.
> Reads on top of `planning/SELF_IMPROVING_COMPANY_PIVOT.md` (the what and the how: architecture, phases, MVP slices, connection model), `planning/SELF_IMPROVING_COMPANY_REFRAME.md` (the thesis), and `planning/COMPETITIVE_LANDSCAPE.md` (where ConnectAI sits). This document does not re-derive any of that. It sequences the build into versioned releases, sets success criteria, and names the north star. Where a claim is made, it points back to the source doc.

> **Positioning note (2026-06-12, board directive).** ConnectAI's current product direction is **self-hostable infrastructure**: the governed-raw company-brain **database** (`packages/database`) plus the **MCP server** (`apps/api/src/routes/mcp/`) that agents and apps build on. The "self-improving company OS" loop, the Signals feed, one-tap propose-act, and the learning-diff cycle that this roadmap sequences are now a **proof-of-concept reference app** running on that substrate, not the near-term product. Proactive insight and signal generation and "next action" prompting are deferred. The live hosted loop stays as a working PoC demo; it is not being removed. This note reframes the positioning only; the release sequence below is preserved as written.

---

## Product vision

ConnectAI is the commoditized self-improving company OS for SMB owner-operators. The owner connects the tools their business already runs on, and ConnectAI ingests that activity, derives a durable Company Brain (voice, policies, entities, history), and runs a continuous agent loop that proposes "here is what I noticed, here is what I would do, tap to approve." The owner approves with one tap, edits before approving, or rejects, and every one of those decisions is the training signal that teaches the workers their business specifically. The customer manages nothing: connections are ours to run (hybrid API plus browser-use), the lake is ours to hold (Postgres plus pgvector holding the governed-raw zone: durable chunked raw provider content plus the derived brain over it, encrypted at rest and one-tap purgeable), and the loop runtime is ours to keep alive. This is the part of Blomfield's five-layer loop that Stafr never built, the learning layer, shipped out of the box for the tens of millions of owner-operators who will never hire an engineer to build it for themselves (see `SELF_IMPROVING_COMPANY_REFRAME.md` sections 1 and 7). The defensible wedge is the full intersection no competitor occupies today: non-technical owner-operator, whole-company, ingests the tools you already use, derives a durable brain, proposes one-tap actions, learns from your edits (see `COMPETITIVE_LANDSCAPE.md`).

---

## Release map

The releases map directly onto the phases and MVP slices defined in `SELF_IMPROVING_COMPANY_PIVOT.md` sections 9 and 10. Nothing here invents new scope; it labels and sequences what those sections already specify.

| Release | Maps to (pivot doc) | One-line goal |
|---------|---------------------|---------------|
| **v0.1** | Phase 0 (decisions, week 1, blocking) plus Phase 1 (foundation) | Settle the gating decisions, stand up the greenfield repo, lift the vault and Gmail connector, define the core abstractions |
| **v0.5 (MVP-0)** | Phase 2 / MVP-0 (Connected + Queryable) | Connect Gmail first (cheapest first proof) plus Google Calendar (the action-proof target), then add Slack and Granola to reach the GTM ingestion goal (Granola plus Slack plus Gmail as the first-class connectors). Stand up the durable grounded company brain, answer semantic / cross-source / temporal / procedural queries, offer read-only proffered insights on a scheduled pass, and prove a small approval-gated action (send a Gmail, create or update a Calendar event) |
| **v0.7 (MVP-1)** | Phase 3 / MVP-1 (the action and learning loop) | Prove the full propose-approve-send-LEARN loop on Gmail: unanswered-email insight, drafted reply, approve or edit, and the edit measurably shifts the next draft |
| **v0.9 (MVP-2)** | Phase 4 / MVP-2 (connection scaling) | Prove connection-scaling with one browser-use long-tail tool onboarded by a single login. Google Drive and SharePoint are the on-deck document stores covered by browser agents (no custom API integration), the concrete payoff of the browser-use thesis |
| **v1.0** | Phase 5 | Breadth of insight types and sources (pulled by the connection-gap signal), harden the learning loop |

Timeline language throughout is relative sequencing and rough week or month ranges. No calendar dates are asserted, consistent with the pivot doc, which dates its phases only as "week 1" and otherwise leaves sequencing relative.

---

## v0.1: Foundation and the gating decisions

Maps to **Phase 0** (decisions, week 1, blocking) and **Phase 1** (foundation) of `SELF_IMPROVING_COMPANY_PIVOT.md` section 10. This release ships no owner-facing loop. It settles the blocking decisions and lays the infrastructure the loop needs.

### Scope

| Item | Detail | Source |
|------|--------|--------|
| Privacy posture decision | SETTLED: governed-raw (founder decision 2026-06-05, superseding the 2026-05-29 derived-durable call). The lake schema and the binding privacy rule (`.claude/rules/database.md`) reflect it: durable chunked raw, encrypted, per-workspace, retention-controlled, one-tap purgeable. | Pivot section 5, section 10 Phase 0; Reframe section 3 Piece 2 |
| Repo and store decisions | Confirm greenfield repo location, confirm Postgres plus pgvector for the derived zone. | Pivot section 10 Phase 0, section 2.2 |
| Pick the proof targets | Confirm the MVP-0 core tools (Gmail plus Google Calendar) and the small action types, choose the MVP-1 insight type, and choose the MVP-2 browser-use proof tool. | Pivot section 10 Phase 0 |
| Lift the vault | Lift `lib/vault/*` wholesale: Infisical in prod, AES-256-GCM dev fallback, `cred_<id>` convention, with its `Credential` metadata table. | Pivot section 3 (lift wholesale), section 10 Phase 1 |
| Lift the Gmail connector | Lift `lib/communication/providers/gmail/*` plus `lib/email/oauth/*`: OAuth, token refresh, read, send, realtime watch plus webhook. First API connector, already done. | Pivot section 3, section 4a |
| Recreate the inference chokepoint | Single legal entry point for inference, enforced by lint, with model routing by task. | Pivot section 2.6, section 3 |
| Approval gate plus hash-chained action ledger | Reimplement the approval-gate pattern (pause, create review item, resume idempotently) against the new proposal model. The per-row hash-chained, integrity-checkable action ledger (prevHash plus integrityHash) ships in MVP-0 as the auditable action and learning trail (founder decision D-A4, engineering.md SR-9, ERD section 4.16, TASK-4). The heavier SOC2-grade two-phase extras stay deferred. | Pivot section 2.7, section 3 |
| Define core abstractions | `Connector`, `Insight` / `Proposal`, `BrainFact` / derived entity, `LoopOrchestrator`, plus the lake schema. | Pivot section 6, section 10 Phase 1 |

### Success criteria (the test that proves it works)

- The privacy posture is recorded as a decision (governed-raw, founder 2026-06-05), and the lake schema reflects it. This was "the single most important thing to settle in week one" (Pivot section 5); it is settled, not deferred.
- The vault is operational in the greenfield repo: a credential round-trips through Infisical under the `cred_<id>` convention with no plaintext in the DB.
- The Gmail connector authenticates a real account, reads a thread, and can send, all through the lifted OAuth path.
- All model calls route through the single inference chokepoint, enforced by the lint rule (a direct provider import fails the build).
- The `Connector`, `Insight` / `Proposal`, and `BrainFact` interfaces compile and the lake schema migrates clean.

### Rough timeline

Phase 0 decisions occupy week 1 and are blocking (Pivot section 10). Foundation work follows immediately. Target for v0.1 as a whole: roughly the first 3 to 5 weeks, front-loaded by the week-1 decision gate.

---

## v0.5: MVP-0, connected and queryable, plus a small proof of action

Maps to **Phase 2** and **MVP-0** of `SELF_IMPROVING_COMPANY_PIVOT.md` (section 9 MVP-0, section 10 Phase 2). Goal: connect the core tools, stand up a durable grounded company brain the owner can query across sources and across time, offer read-only proffered insights on a light scheduled pass, and prove a small, approval-gated slice of action. The full propose-approve-send-LEARN loop is the next release (v0.7).

### Scope

| Item | Detail | Source |
|------|--------|--------|
| Connect the core tools | Gmail first (lifted, the cheapest first proof), plus Google Calendar (the cheap source and the action-proof target). Both API connectors, OAuth, tokens to the vault. Then add Slack and Granola as first-class API connectors to reach the GTM ingestion goal: Granola plus Slack plus Gmail are the high-signal first-class sources to have connected by go-to-market. Google Drive and SharePoint are on deck, covered by browser agents (see v0.9), not custom API integrations. | Pivot section 9 MVP-0, section 4a |
| Durable grounded company brain | The derived zone: episode log plus the derived knowledge layer (entities, facts, summaries), grounded with breadcrumbs (provider plus external id plus permalink). The asset the queries run over. | Pivot section 9 MVP-0, section 2.2 |
| Semantic, cross-source, and temporal/reflective queries | The owner can ask questions of the brain and get grounded answers that span sources and time ("what changed this week", "what did we agree at the April review"). | Pivot section 9 MVP-0, section 6 |
| Procedural / policy queries (in scope) | An authoritative-version store plus a `lookup_policy` tool so "what is my refund policy" returns the current authoritative version by exact lookup, not top-k similarity. | Pivot section 9 MVP-0; Eng ED-14 |
| Read-only proffered insights | A minimal scheduled pass surfaces useful observations ("three leads went quiet this week") as read-only cards. This is a light scheduled pass, not the full durable loop runtime. | Pivot section 9 MVP-0, section 6 |
| A small proof of action (thin slice) | Two action types behind the approval gate: send an email via Gmail, and create or update a Google Calendar event. Each is approval-gated and logged to the action ledger. Thin action slice only. | Pivot section 9 MVP-0, section 2.7 |
| Query and reflection surface plus a thin take-action surface | A surface to ask the brain and read proffered insights, plus a thin take-action surface for the two action types (approve / edit / reject), reusing the SideBySide discipline (source read-only, editable output, three interactions max). | Pivot section 7; Reframe section 3 Piece 3 |
| Cold start | The first grounded answer runs against a bounded recent window within minutes of connecting; full history backfills asynchronously; freshness and coverage are surfaced to the owner. | Pivot section 9 MVP-0 |

Deferred to the next release (v0.7): general actioning across tools, the edit-driven learning loop, and the browser-use connectors.

### Success criteria (the test that proves it works)

This is the pivot doc's stated MVP-0 success test (Pivot section 9):

- A founder connects Gmail and Google Calendar, and within minutes gets a grounded answer against a bounded recent window (with freshness and coverage shown), or a useful read-only proffered insight.
- Semantic, cross-source, temporal/reflective, and procedural/policy queries all return grounded answers.
- The founder can approve a small action (send a Gmail or create/update a Calendar event) and it executes through the approval gate and lands in the action ledger.

The edit-shifts-the-next-draft learning test moves to v0.7 (the action and learning release). The whole point of v0.5 is to prove the brain is grounded and queryable and that a small approved action executes safely.

### Rough timeline

Follows v0.1 directly. The brain pipeline plus the durable scheduled pass and the thin action slice make this the longest single release: roughly 4 to 8 weeks after foundation lands.

---

## v0.7: MVP-1, the action and learning loop on Gmail

Maps to **Phase 3** and **MVP-1** of `SELF_IMPROVING_COMPANY_PIVOT.md` (section 9 MVP-1, section 10 Phase 3). Goal: close the entire propose-approve-send-LEARN loop once, end to end, on the source we already have, on top of the brain MVP-0 built.

### Scope

| Item | Detail | Source |
|------|--------|--------|
| `LoopOrchestrator` plus reason and propose stages | The per-workspace continuous loop over the derived zone, replacing MVP-0's light scheduled pass. Hybrid trigger model: a new-data event from ingestion wakes the loop, plus a periodic tick for time-based signals. Built on a durable step engine (Inngest recommended for the MVP). | Pivot section 2.3, section 6, section 10 Phase 3 |
| One insight type end to end | "Unanswered customer email older than N hours" becomes a drafted reply in the owner's voice. | Pivot section 9 MVP-1, section 6 stage 4 |
| Full take-action card UI | The feed card with the proposed action drafted in the owner's voice, one tap to approve, edit before approving, or reject. Reuse the SideBySide discipline. | Pivot section 7; Reframe section 3 Piece 3 |
| Edit-driven learning capture | Capture the approve or edit as the learning signal. On owner approval of the mutation, write the inferred preference back to the brain (versioned, reversible), and the next draft measurably shifts. | Pivot section 8, section 9 MVP-1 |

### Success criteria (the test that proves it works)

This is the pivot doc's stated MVP-1 success test, verbatim in intent (Pivot section 9):

- An unanswered email produces a card.
- The owner edits the draft and approves.
- The reply sends through the Gmail connector.
- The edit measurably shifts the next draft (the learning signal lands in the brain and changes subsequent proposals).

"If that feels good, the thesis is real" (Pivot section 9). The whole point of v0.7 is to reach that judgment.

### Rough timeline

Follows v0.5. The loop runtime is "the hardest rebuild" (Pivot section 2.3): roughly 3 to 6 weeks after MVP-0 lands.

---

## v0.9: MVP-2, prove connection-scaling with browser-use

Maps to **Phase 4** and **MVP-2** of `SELF_IMPROVING_COMPANY_PIVOT.md` (section 9 MVP-2, section 10 Phase 4). Goal: prove that onboarding a new tool is configuration plus a one-time login, not an engineering project.

### Scope

| Item | Detail | Source |
|------|--------|--------|
| Generalize the `Connector` abstraction | Make API and browser-use sit behind one interface so the loop never knows which mechanism backs a connection. Adding a tool becomes a registry entry plus a one-time login, not a loop code change. | Pivot section 2.4, section 9 MVP-2 |
| Browser-use session capture | Owner logs in once in a hosted/controlled session, clears their own 2FA, we snapshot `storageState` and encrypt it into the vault under `cred_<id>`. No raw passwords stored. | Pivot section 2.5, section 4b |
| Vision-driven read/act agent plus sandboxing | A computer-use plus DOM-hybrid agent with a bounded action budget, one sandboxed browser context per workspace. Every mutating action routes through the approval gate; every action plus a screenshot lands in the action ledger. Managed remote-browser infra recommended (buy for MVP-2), interface kept provider-agnostic. | Pivot section 2.5, section 4b |
| Per-connector resilience | A layout smoke-check flips the connection to `ACTION_REQUIRED` rather than acting blindly when the page no longer looks as expected. Periodic cadence only, never high-frequency. | Pivot section 2.5, section 4b |
| Onboard one long-tail tool | Pick by: web UI (not native-only), owner operates their own account, low anti-bot risk. Never browser-drive a source with a sanctioned API. Google Drive and SharePoint are the on-deck document stores this proves out: cover them via browser agents (browser-use connectors) rather than building each integration, the concrete payoff of the browser-use thesis. (Granola is connected first-class via API to reach the GTM ingestion goal, so it is not the browser-use proof; pick a long-tail web tool for the proof.) | Pivot section 9 MVP-2, section 4b |

### Success criteria (the test that proves it works)

This is the pivot doc's stated MVP-2 success test (Pivot section 9):

- A tool ConnectAI wrote zero API code for becomes a working source and action target.
- It is onboarded by a one-time login alone.
- The browser-use agent reads from it into the lake and executes an approved action against it, with the action and a screenshot recorded in the ledger.

### Rough timeline

Follows v0.7. Browser-use is greenfield (no existing infra in the repo) and is the connection-scaling MVP workstream, explicitly after the loop is proven on Gmail (Pivot section 4b). Rough range: 4 to 6 weeks.

---

## v1.0: Breadth and depth, hardened learning

Maps to **Phase 5** of `SELF_IMPROVING_COMPANY_PIVOT.md` section 10. Goal: grow the surface area of what ConnectAI can notice and act on, with breadth pulled by real need rather than pushed speculatively.

### Scope

| Item | Detail | Source |
|------|--------|--------|
| More insight types | Beyond unanswered-email: cold leads, overdue invoices, repeat unanswered customer questions, reply-rate drops. Each is an observation, proposed action, rationale, confidence. | Pivot section 6 stage 3, section 10 Phase 5; Reframe section 3 Piece 3 |
| More sources, pulled by the gap signal | Breadth growth is pulled by the connection-gap signal: "replies about invoices keep failing because no tool here can see invoices, connect your accounting tool." The browser-use model fills the gap without an engineering project. | Pivot section 8, section 10 Phase 5 |
| Harden the learning loop | Brain updates, reasoning-context updates, and connection-gap signals all matured. Every mutation owner-approved, versioned, reversible. Detecting and surfacing the gap is in scope; full automatic tool synthesis stays out (see below). | Pivot section 8, section 10 Phase 5 |
| Reintroduce heavier audit only as needed | The per-row hash-chained action ledger already ships in MVP-0. Bring back the heavier SOC2-grade two-phase audit machinery only when compliance demands it. | Pivot section 10 Phase 5, section 2.7 |
| Cross-business structural meta-learning (foundation) | Begin learning from the structure of what works across the population, never from stored customer content, to lift the day-one baseline worker. This is the real flywheel. | Reframe section 4 |

### Success criteria (the test that proves it works)

- Multiple distinct insight types run concurrently in production for a real workspace, each producing approvable cards.
- At least one new source is connected because the connection-gap signal surfaced the need (breadth was pulled, not pushed).
- Across a workspace's history, edit magnitude trends down over time (the learning loop is measurably working; see metrics below).
- Every brain and context mutation in the period is owner-approved, versioned, and reversible, with a working diff and revert.

### Rough timeline

Phase 5 is open-ended and continuous (Pivot section 10 describes it as ongoing "breadth plus depth"). Treat v1.0 as the threshold where multiple insight types and at least one gap-pulled source are live, roughly 2 to 4 months after v0.9, then continuous thereafter.

---

## North-star and metrics

The north star is set by the reframe doc, which is explicit that for an SMB the headcount being replaced is the owner's own hours (Reframe section 5, "Burn tokens, not headcount").

**North star: owner-hours removed, and decisions made without the owner in the loop.** Not "tokens per employee." We make money when workers burn tokens doing real work, so the alignment is to push more of the business through the loop rather than ration it (Reframe section 5).

Supporting metrics, each tied to a thing the docs say must be true:

| Metric | What it proves | Source |
|--------|----------------|--------|
| **Proposal acceptance rate** | The loop proposes things the owner actually wants. Approve, edit, reject is the supervision channel. | Pivot section 7; Reframe section 3 Piece 3 |
| **Edit magnitude trending down** | The learning is working. If the brain is absorbing the owner's voice and preferences, the owner should need to edit less over time. This is the direct readout of the v0.7 and v1.0 learning success criteria. | Pivot section 8, section 9 MVP-1 |
| **Time-to-first-value at onboarding** | The "manage nothing" promise holds. The owner connects tools and, within minutes, gets a grounded answer against a bounded recent window or a useful proffered insight (the MVP-0 cold-start test), then an approvable card. The brain is seeded at onboarding. | Reframe section 3 Piece 2; Pivot section 7, section 9 MVP-0 |
| **Sources connected per workspace** | Breadth of signal, which mitigates the low-volume-per-business risk (richer signal even for a solo operator) and is the lever the connection-gap signal pulls. | Pivot section 11, section 8; Reframe section 6 |

---

## Explicitly out of scope (for now)

These are deliberately deferred, each grounded in the source docs. Naming them protects the schedule and the trust posture.

- **Full automatic tool synthesis.** Detecting and surfacing the connection gap is in scope and cheap; generating new tools end to end is too far and too risky for someone's livelihood (Pivot section 8; Reframe section 3 Piece 3).
- **Multi-tenant cross-business content sharing.** Cross-business learning is structural and privacy-first (it learns from the shape of what works, never from stored customer content). Sharing customer content across businesses is never in scope (Reframe section 4; Pivot section 2.7).
- **Enterprise compliance machinery.** Only the SOC2-grade two-phase extras are deferred. The per-row hash-chained, integrity-checkable action ledger (prevHash plus integrityHash) ships in MVP-0 as the audit and learning trail; the heavier two-phase machinery returns only when compliance demands it (Pivot section 2.7, section 3, section 10 Phase 5).
- **Column-level envelope encryption on durable raw, and the full pre-GA compliance posture.** Governed-raw retention is DECIDED and in scope (founder 2026-06-05): ConnectAI durably stores encrypted, per-workspace, retention-bounded chunked raw, accepting the PII-custodian obligations that follow (`.claude/rules/database.md`). What stays deferred is the heavier hardening on top of it: column-level envelope-per-workspace encryption on `Chunk.rawText` (a documented upgrade, bounded by the plaintext ANN vectors that already exist) and the GA compliance machinery (DPA/subprocessor posture, lawful-basis story, GDPR Art 28/6 alignment). These are pre-GA blockers, not MVP-0 scope (database.md sections 5 and 7).

---

## Phase 0 privacy posture decision: SETTLED (governed-raw)

This was the single hard prerequisite for the lake, and therefore for everything downstream of v0.1. It is now resolved.

A lake that durably holds communications collided head-on with the prior rule that forbade persisting provider message bodies, subjects, sender names, and message IDs (Reframe section 3 Piece 2; Pivot section 5). The posture was chosen consciously before the lake schema was built:

- **DECIDED: governed-raw** (founder decision 2026-06-05, superseding the 2026-05-29 derived-durable call). ConnectAI durably stores chunked raw provider content (`Chunk.rawText`), per-workspace, encrypted at rest in a key-separated zone, retained on a configurable policy, never trained on, and one-tap purgeable. The recall layer runs over the full raw substrate rather than a lossy derived distillation. This accepts that ConnectAI is a PII custodian and is backed by the rewritten binding rule (`.claude/rules/database.md`).
- **Superseded option: derived-durable, raw-ephemeral.** Durably store only synthesized intelligence plus breadcrumbs. Was the prior default; reversed because it left recall lossy and grounding dependent on the source still existing upstream.

With zero users at the time of the flip, this was a clean design choice, not a migration. The binding rule and the lake schema (`packages/database/prisma/schema.prisma`) now reflect governed-raw. What remains deferred is the hardening on top of it (see "Explicitly out of scope" above).
