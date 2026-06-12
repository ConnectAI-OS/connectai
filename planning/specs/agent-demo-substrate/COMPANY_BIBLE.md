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
