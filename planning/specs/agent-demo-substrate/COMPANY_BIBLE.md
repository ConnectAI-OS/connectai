# AsterOps company bible (demo data source of truth)

> The single registry of entities and their **cross-connector appearances**. Every fixture (S2/S3) references an entity here. The whole point: the same people / deals / projects / customers recur across connectors so cross-functional queries resolve. STARTER, fleshed out in S0. No em dashes (CLAUDE.md). All data is synthetic; no real people, domains, or secrets.

## The company

**AsterOps** is an early-stage B2B SaaS startup (~14 people) selling an ops-automation platform to mid-market companies. Current arc: shipping a **mobile app launch** (Q4), running a **website redesign**, pushing a **Q3 sales quarter** with two marquee renewals/expansions, and managing a few **support escalations** that touch churn risk. This arc must be legible from the data alone.

## People (internal) — recur in Gmail, Slack, Calendar, Granola, Notion authors, Linear/GitHub assignees

| Key | Name | Role | Shows up in |
|---|---|---|---|
| `p_ceo` | Joi Reyes | CEO / founder | Gmail (exec threads), Slack #general, Granola (board + sales calls), Calendar |
| `p_cto` | Marcus Vogel | CTO / founder | Slack #eng, GitHub PRs, Linear, Granola (eng syncs) |
| `p_head_sales` | Priya Nair | Head of Sales | HubSpot (deal owner), Gmail (customer threads), Granola (sales calls) |
| `p_ae` | Devon Clarke | Account Executive | HubSpot, Gmail, Calendar (demos) |
| `p_support_lead` | Sofia Marin | Support Lead | Intercom (assignee), Slack #support |
| `p_pm` | Alex Tan | Product Manager | Notion (specs), Linear, Granola (standups) |
| `p_eng1` | Ravi Iyer | Senior Engineer | GitHub, Linear, Slack #eng |
| `p_finance` | Lena Brandt | Finance/Ops | Stripe (admin), QuickBooks-style refs, Gmail (invoices) |

## Customers / accounts — the correlation anchors (recur in HubSpot, Gmail, Granola, Intercom, Stripe)

| Key | Account | Deal state | Cross-connector trail (the demo gold) |
|---|---|---|---|
| `c_acme` | **Acme Robotics** | Q3 renewal + expansion, $48k ARR | HubSpot deal (Priya) + Gmail renewal thread + Granola "Acme QBR" call + **Linear blocker** (SSO bug) + Stripe invoice + 1 Intercom escalation |
| `c_nimbus` | **Nimbus Logistics** | New-business, late stage, $30k | HubSpot deal (Devon) + Gmail security-review thread + Granola demo + Notion "Nimbus security questionnaire" |
| `c_orion` | **Orion Health** | **Churn risk**, $22k | Intercom tickets (downtime complaints) + low Stripe usage + Slack #support thread + Granola "Orion save call" |
| `c_vela` | **Vela Foods** | Expansion, healthy | Stripe upgrade + HubSpot expansion note + happy Intercom CSAT |

## Projects / initiatives — recur in Notion, Linear, GitHub, Granola, Slack

| Key | Project | Trail |
|---|---|---|
| `proj_mobile` | **Mobile App Launch (Q4)** | Notion spec + Linear epic + GitHub PRs + Granola "launch readiness" + the **Acme SSO blocker** intersects here |
| `proj_web` | **Website Redesign** | Notion brief + Linear issues + GitHub repo + Slack #marketing |
| `proj_sso` | **Enterprise SSO** | Linear bug (blocks Acme renewal) + GitHub PR + Intercom ticket from Acme + Gmail thread with Acme IT |

## The load-bearing cross-connector chains (what the demo scenarios traverse)

1. **Acme renewal chain** (Sales scenario): `c_acme` HubSpot deal -> Gmail renewal thread -> Granola QBR call notes -> `proj_sso` Linear blocker -> Stripe invoice -> Intercom escalation. A "draft the Acme renewal email" agent must surface the SSO blocker as the renewal risk.
2. **Churn-risk chain** (Support scenario): `c_orion` Intercom downtime tickets + low Stripe usage + Slack #support + Granola save-call. "Which customers are at churn risk?" must rank Orion.
3. **Mobile launch chain** (Eng scenario): `proj_mobile` Notion spec + Linear epic + GitHub PRs + Granola readiness, with `proj_sso` blocking. "What's blocking the mobile launch?" must name the SSO bug.
4. **Revenue chain** (Finance scenario): Stripe MRR + HubSpot pipeline (Acme/Nimbus/Vela). "MRR and deals closing this quarter?" must total them.
5. **Weekly pulse** (CEO scenario): `whats_changed` across all 10 sources for the trailing week.

## Fixture authoring rules (enforced from S1)

- Every fixture record references an entity key above (a person / account / project), so links resolve at ingest (participant handles, entity resolution).
- Realistic volume, not toy: each connector gets enough records (target ranges set in S1) that retrieval has to rank, not just echo.
- Dates cluster in a ~6-week window around "now" (plus a few forward calendar events) so freshness + `whats_changed` read naturally.
- No real PII, domains, or secrets. Emails use `@asterops.example` / `@<customer>.example`.

---

## Finalized identifiers (canonical; every fixture uses these verbatim)

Company domain: `asterops.example`. Product name: **AsterOps**.

| Key | Name | Email | Notes |
|---|---|---|---|
| `p_ceo` | Joi Reyes | joi@asterops.example | founder/CEO |
| `p_cto` | Marcus Vogel | marcus@asterops.example | founder/CTO |
| `p_head_sales` | Priya Nair | priya@asterops.example | Head of Sales, owns Acme |
| `p_ae` | Devon Clarke | devon@asterops.example | AE, owns Nimbus |
| `p_support_lead` | Sofia Marin | sofia@asterops.example | Support Lead |
| `p_pm` | Alex Tan | alex@asterops.example | PM |
| `p_eng1` | Ravi Iyer | ravi@asterops.example | Senior Eng |
| `p_finance` | Lena Brandt | lena@asterops.example | Finance/Ops |

| Account | Domain | Primary contact (external) | Deal id |
|---|---|---|---|
| Acme Robotics | acme.example | Tom Becker (tom@acme.example), IT: ian@acme.example | `deal_acme_renewal` |
| Nimbus Logistics | nimbus.example | Dana Ortiz (dana@nimbus.example) | `deal_nimbus_new` |
| Orion Health | orion.example | Grace Liu (grace@orion.example) | `deal_orion_renewal` |
| Vela Foods | vela.example | Paul Mendez (paul@vela.example) | `deal_vela_expansion` |

**Time anchor:** all fixtures date within `[NOW-42d, NOW+14d]`. The orchestrator stamps relative offsets at seed time (no hardcoded absolute dates; `Date.now()` resolved in the orchestrator, never in fixtures, mirroring the existing harness).

## Per-connector record manifest (S2 = comms+docs, S3 = eng+gtm+support)

Counts are minimums sized so retrieval must RANK, not echo. Every record names >=1 entity key so links resolve. "Load-bearing" rows carry a demo-scenario chain and are mandatory.

### S2 - comms + docs

**Gmail** (>=10 threads). Load-bearing: (a) Acme renewal thread `priya<->tom` referencing the SSO blocker + the renewal quote; (b) Nimbus security-review thread `devon<->dana` with a security questionnaire ask; (c) Orion downtime apology thread `sofia<->grace`; (d) a Stripe invoice-receipt thread to `lena`. Filler: internal launch-coordination threads, a website-redesign vendor thread.

**Google Calendar** (>=8 events, incl. 2 forward). Load-bearing: Acme QBR/renewal kickoff (attendees priya, tom); mobile launch readiness review (marcus, alex, ravi); Orion save-call (sofia, grace, FORWARD-dated). Filler: recurring weekly standup, board meeting, 1:1s, a Nimbus demo.

**Slack** (>=4 channels: #general, #eng, #sales, #support; >=20 messages). Load-bearing: #support Orion downtime thread (sofia) cross-refs the Intercom ticket; #eng SSO-bug thread (marcus, ravi) cross-refs the Linear issue; #sales Acme renewal-risk note (priya). Filler: launch chatter, website redesign.

**Granola** (>=5 meeting notes w/ transcripts). Load-bearing: "Acme QBR" (decision: renewal contingent on SSO fix, owner ravi); "Mobile launch readiness" (decision: ship date, blocker = SSO); "Orion save call" (churn risk, commitments). Filler: weekly eng sync, board prep.

**Notion** (>=6 docs). Load-bearing: "Mobile App Launch spec" (proj_mobile); "Enterprise SSO design" (proj_sso, links Acme); "Nimbus security questionnaire"; "Website redesign brief". Filler: company wiki, Q3 plan.

### S3 - eng + gtm + support

**Linear** (>=12 issues across proj_mobile/proj_web/proj_sso). Load-bearing: `SSO-bug` issue (assignee ravi, blocks proj_mobile, tagged customer:Acme); mobile-launch epic issues; website-redesign issues. Mix of states (todo/in-progress/done).

**GitHub** (>=8 issues/PRs). Load-bearing: SSO fix PR (author ravi) referencing the Linear issue; mobile-app PRs; website repo PRs.

**HubSpot** (4 deals + contacts). The 4 deals above with stage/amount/close-date/owner; contacts per account. Load-bearing: `deal_acme_renewal` (stage: contract-sent, $48k, close this quarter), `deal_nimbus_new` (stage: security-review, $30k), `deal_orion_renewal` (stage: at-risk, $22k), `deal_vela_expansion` (stage: closed-won, +$12k).

**Stripe** (4 customers + subs + invoices). MRR composition: Acme $4k/mo, Nimbus (pending), Orion $1.8k/mo + a downgrade signal (low usage), Vela $2.4k/mo (recent upgrade). >=6 invoices, 1 failed/overdue on Orion.

**Intercom** (>=8 conversations). Load-bearing: 2 Orion downtime/escalation tickets (assignee sofia, negative sentiment); 1 Acme SSO support ticket (cross-refs proj_sso); 1 Vela happy CSAT. Filler: routine how-to tickets.

## Demo scenario acceptance answers (S4 assertions)

Each scenario's grounded answer (via `ask` and the MCP `ask` tool) MUST contain these load-bearing facts, each with a citation:

1. **Sales - "Draft the Acme Q3 renewal email":** must surface that the renewal ($48k, contract-sent, closing this quarter) is gated on the **SSO bug fix** (the Linear/GitHub blocker + the QBR decision), and reference the open Acme support ticket. Citations span HubSpot + Granola + Gmail + Linear/Intercom.
2. **Support - "Which customers are at churn risk?":** must rank **Orion Health** first, citing the downtime Intercom tickets + low/overdue Stripe usage + the save-call.
3. **Eng - "What's blocking the mobile launch?":** must name the **Enterprise SSO bug** (Linear issue + GitHub PR) and the readiness-review decision; cite proj_mobile + proj_sso.
4. **Finance - "MRR and deals closing this quarter?":** must total MRR from Stripe (Acme+Orion+Vela, ~$8.2k/mo) and list HubSpot deals closing this quarter (Acme $48k; Vela closed-won +$12k).
5. **CEO - "Summarize this week across the company":** `whats_changed` must surface items from >=4 distinct sources in the trailing window (a deal move, an eng decision, a support escalation, a launch milestone).

> S4 turns each bullet into a concrete assertion (the answer text contains the fact + a non-empty citation). A scenario passes only when the grounded answer is observed in the running app, not a unit mock.
