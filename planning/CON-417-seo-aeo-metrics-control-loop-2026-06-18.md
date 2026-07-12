# CON-417 — SEO/AEO metrics control loop and auto-follow-up thresholds

Date: 2026-06-18
Status: implementation packet prepared
Owner: SEO/AEO Analytics and Performance Specialist

## Goal

Define the minimum operating system for connectAI blog SEO/AEO monitoring so every live page is tracked, indexing failures are caught early, decay is surfaced on cadence, and refresh work is routed to the right specialist with deterministic thresholds.

This document is intentionally operational, not aspirational. It defines:

- the inventory that must exist
- the reports that must run
- the thresholds that create follow-up work
- the owner routing for each triggered follow-up
- the approval boundaries that stop automation from crossing content or credential gates

## Source-of-truth evidence

- `docs/seo-aeo-agent-team-members.md`
  - analytics specialist owns post-publish report, weekly report, monthly report, decay detection, refresh recommendations
  - search console specialist owns indexability and submission checks
  - GM owns ambiguity resolution and approval routing
- `docs/seo-aeo-factory-operations.md`
  - defines gate flow, queue states, requeue rules, and quota constraints
- `docs/seo-aeo-handoff-artifacts.md`
  - defines packet-level evidence, assumptions, unresolved risks, and done/not-done gating fields
- `docs/seo-aeo-approval-boundaries.md`
  - defines approval ownership and human-gated actions
- `/home/thor/.paperclip/instances/default/skills/ca79c1b7-80d7-443d-af67-930d4238be96/connectai-performance-monitor/SKILL.md`
  - requires business-impact framing over vanity metrics
  - requires explicit next actions, owners, risk classes, and approval requirements
  - defines the reporting cadences: post-publish, weekly, monthly, anomaly

## Required operating artifacts

The control loop is not active unless these artifacts exist and are kept current.

### 1. Content inventory

One row per live or planned blog URL.

Required fields:

- `url`
- `slug`
- `cluster`
- `target_query_primary`
- `target_query_secondary`
- `publish_date`
- `last_refresh_date`
- `canonical_status`
- `approval_status`
- `gsc_submission_status`
- `index_status`
- `owner_writer`
- `owner_editor`
- `owner_cluster`
- `risk_notes`

### 2. Follow-up queue

One row per triggered action.

Required fields:

- `opened_at`
- `url`
- `trigger_type`
- `trigger_detail`
- `severity`
- `owner_agent`
- `approval_required_from`
- `status`
- `closed_at`
- `resolution_note`

### 3. Reporting outputs

- `post_publish_report`
- `weekly_operating_report`
- `monthly_performance_report`
- `anomaly_report`

Each report must include:

- evidence
- assumptions
- unresolved risks
- recommendations with owner, risk class, and approval requirement

## Scorecard data contract

### Data source assumptions for each metric

- Approval throughput: gate/submission packets from `docs/seo-aeo-handoff-artifacts.md` and `docs/seo-aeo-factory-operations.md`.
- QA first-pass rate: QA packet timestamps and gate transitions from handoff records.
- Source compliance: source evidence fields present in QA/publish packets (from gate packets).
- Indexed URL rate: Search Console specialist status fields and monitoring packets.
- AI citation growth: AI citation observations recorded in monitoring packets for AEO-priority URLs.
- Blocked-item age: open follow-up rows and `opened_at` values from the follow-up queue.

## Control loop cadence

### Post-publish: D0 to D14

Run for every newly published URL.

- D0: inventory row created, canonical URL confirmed, publish approval recorded
- D1: confirm URL is present in XML sitemap and reachable by crawler
- D3: check index status and first-search-console signal
- D7: classify as indexed, pending, or at-risk
- D14: escalate persistent non-indexation or no-impression cases

### Weekly: every active Friday close

Review all live pages and all pages published or refreshed in the prior 56 days.

Minimum weekly outputs:

- live page coverage count
- missing inventory rows
- indexing failures and pending cases
- early traction winners
- decay alerts
- refresh backlog
- AI citation changes for tracked AEO pages

### Monthly: first business day of month

Review by URL and by cluster.

Minimum monthly outputs:

- clicks, impressions, CTR, average position
- indexed URL rate
- indexing latency for newly published pages
- AI citation and mention trend
- refresh win/loss review
- backlog age and closure rate

### Ad hoc anomaly

Run when a threshold triggers outside the normal cadence.

## Success metrics, formulas, and owners

The scorecard is calculated per week and by rolling 28-day windows.

### Scorecard input matrix

| Metric | Formula | Watch threshold | Primary owner | Escalation owner |
| --- | --- | --- | --- | --- |
| Approval throughput | `approved_submissions / total_submissions` | amber if `< 0.90`, red if `< 0.75` | SEO/AEO General Manager | Analytics and Performance Specialist |
| QA first-pass rate | `qa_first_pass_within_24h / total_to_gate_b` | amber if `< 0.90`, red if `< 0.80` | Analytics and Performance Specialist | SEO/AEO General Manager |
| Source compliance | `source_compliant_urls / total_live_urls` | red if `< 0.95` | SEO/AEO General Manager | Search Console and Internal Linking Specialists (as applicable) |
| Indexed URL rate | `indexed_urls / submitted_urls` | amber if `< 0.95`, red if `< 0.85` over rolling 24h window | Search Console and Indexing Specialist | SEO/AEO General Manager |
| AI citation growth | `(current_28d_citations - prev_28d_citations) / max(1, prev_28d_citations)` | red if `< 0` for AEO-priority URLs | AI Search and GEO Specialist | SEO/AEO General Manager |
| Blocked-item age | `avg(now - opened_at)` and `max(now - opened_at)` for open follow-up rows | red if `avg > 7` days or `max > 14` days | Analytics and Performance Specialist | SEO/AEO General Manager |

### Triggered action rules

- Amber metrics create advisory follow-up entries with 72-hour due dates.
- Red metrics create requeue entries and assign owners immediately.
- Any two or more red metrics in one review cycle create a severity-4 review packet and pause cluster-level new submissions until a plan is set.
- Repeatedly red for two consecutive weeks escalates to GM execution path with mandatory owner-specific accountability notes.

### Automated action-state policy

When metric thresholds or trigger-family rules are breached, the loop applies one of three work states:

- **Requeue**
  - Trigger: amber scorecard breach, moderate red in a low-risk family, or single-family non-blocking quality gap.
  - Required fields in follow-up row:
    - `status = requeued`
    - `severity = medium`
    - `due_at`:
      - inventory and metadata gaps: `+1` business day
      - indexation or traction gaps: `+3` business days
      - decay and query-control gaps: `+4` business days
  - Approval required from: `none` or `seo_gm` when routing is blocked by evidence conflict.

- **Escalate**
  - Trigger: any high-severity family breach, two red breaches in one family, or stale critical follow-up.
  - Required fields in follow-up row:
    - `status = escalated`
    - `severity = high`
    - `due_at = +1` business day
    - `owner_agent = SEO/AEO General Manager`
    - `approval_required_from = seo_gm`
  - If a public-content change is already proposed, `approval_required_from = sebastian`.

- **Refresh work order**
  - Trigger: threshold patterns tied to sustained performance decay, citation loss, persistent deindexation, or repeated weak CTR on indexed URLs.
  - Required fields in follow-up row:
    - `trigger_type = refresh_backlog`
    - `status = queued`
    - `requeue_reason` set to one of:
      - `deindexation`
      - `traffic_decay`
      - `ctr_decay`
      - `ai_citation_loss`
      - `ranking_decline`
      - `no_index`
    - Owner assigned by trigger family per follow-up routing matrix.

### Aging control for open follow-ups

- Amber follow-up open past `7` days:
  - promote from `queued`/`requeued` to `escalated`.
  - GM reassigns owner and refreshes due date on requeue.
- High-severity follow-up open past `3` days:
  - promote to `escalated`.
  - must be placed in the next GM operating review packet.
- Any open follow-up older than `14` days:
  - block cluster-level submissions in that cluster until reassigned.

## Deterministic thresholds

These thresholds are the default follow-up triggers. They are conservative and should under-surface rather than spam. If better historical baselines become available, GM can approve a revision.

### A. Inventory integrity

Trigger: live URL discovered without an inventory row

- threshold: any live page missing from inventory for more than 1 business day
- owner: Analytics and Performance Specialist
- follow-up: add row, backfill publish metadata, notify GM if source data is incomplete
- severity: medium
- approval: none

Trigger: inventory row exists but `approval_status`, `canonical_status`, or `publish_date` is blank

- threshold: any missing required field for more than 1 business day after publish
- owner: GM
- follow-up: route missing metadata to owning specialist
- severity: medium
- approval: none

### B. Indexation control

Trigger: not indexed after publish

- threshold 1: not indexed by D3
- owner: Search Console Specialist
- follow-up: verify crawlability, canonical, sitemap presence, robots, and rendering
- severity: low
- approval: none

- threshold 2: not indexed by D7
- owner: Search Console Specialist
- follow-up: prepare indexation follow-up packet with technical evidence
- severity: medium
- approval: GM review required before any submission action

- threshold 3: not indexed by D14
- owner: GM
- follow-up: strategic escalation, assign technical SEO or CMS fix path
- severity: high
- approval: GM; Sebastian only if public content or irreversible site changes are proposed

Trigger: indexed page drops out of index

- threshold: page previously indexed, now excluded or not indexed on two consecutive weekly checks
- owner: Search Console Specialist
- follow-up: technical recheck plus GM summary
- severity: high
- approval: GM review required before resubmission

### C. Early traction control

Trigger: no impressions after publish

- threshold: zero impressions by D7 for an indexed page
- owner: Analytics and Performance Specialist
- follow-up: validate query targeting and cluster mapping, then route to Keyword Research if targeting is weak
- severity: medium
- approval: none

- threshold: zero impressions by D14 for an indexed page
- owner: GM
- follow-up: decide whether to refresh metadata, internal links, or query target
- severity: high
- approval: GM; Sebastian if public positioning changes materially

Trigger: impressions present but CTR materially weak

- threshold: page has at least 200 impressions in the last 14 days and CTR is below 1.5%, or CTR is 30% below cluster median when cluster median exists
- owner: GM
- follow-up: route title/meta testing recommendation to writer/editor/CTA owner
- severity: medium
- approval: Sebastian approval required before final public content changes

### D. Ranking and query control

Trigger: average position decline on priority query

- threshold: drop of 3 or more positions over 14 days for the primary target query, with at least 100 impressions in both periods
- owner: Keyword Researcher
- follow-up: inspect intent mismatch, SERP changes, and competing pages
- severity: medium
- approval: none for diagnosis, GM for recommended public changes

Trigger: page ranks but wrong query mix dominates

- threshold: more than 50% of impressions come from off-target or low-intent queries over a 28-day window
- owner: Keyword Researcher
- follow-up: re-evaluate cluster assignment and content angle
- severity: medium
- approval: GM for content-change recommendation

### E. Decay control

Trigger: traffic decay

- threshold: clicks down 30% or more versus prior 28-day period, with impressions down 20% or more and no known seasonality explanation
- owner: Analytics and Performance Specialist
- follow-up: create decay diagnosis packet
- severity: medium
- approval: none

- threshold: clicks down 40% or more for two consecutive weekly checks
- owner: GM
- follow-up: assign refresh recommendation owner
- severity: high
- approval: GM; Sebastian if refresh changes public claims or positioning

Trigger: CTR decay without demand decay

- threshold: CTR down 25% or more versus prior 28-day period while impressions are flat within +/-10%
- owner: CTA Specialist plus Editor
- follow-up: snippet and promise alignment review
- severity: medium
- approval: Sebastian approval before final public change

### F. AI citation and answer visibility control

Trigger: no AI citation footprint for AEO-targeted page

- threshold: zero tracked AI mentions or citations by D14 for a page explicitly marked AEO-priority
- owner: GEO Specialist
- follow-up: inspect answer extractability, summary blocks, and citation-worthiness
- severity: medium
- approval: none for diagnosis, GM for public-content recommendation

Trigger: AI citation loss

- threshold: 50% or greater drop in tracked AI citations or answer mentions over 28 days for a page that previously had at least 2 tracked citation events
- owner: GEO Specialist
- follow-up: inspect answer coverage loss, SERP/LLM answer replacement, and competitor displacement
- severity: high
- approval: GM for content recommendation

### G. Refresh backlog control

Trigger: refresh recommendation sits idle

- threshold: approved refresh action older than 14 days with no assignee
- owner: GM
- follow-up: assign owner and due date
- severity: medium
- approval: none

Trigger: stale high-priority decay item

- threshold: high-severity decay or deindexation item open for more than 7 days
- owner: GM
- follow-up: escalation in operating review
- severity: high
- approval: none

## Follow-up routing matrix

| Trigger family | Primary owner | Secondary owner | Typical output |
| --- | --- | --- | --- |
| inventory gaps | Analytics | GM | inventory correction, missing-data note |
| indexation failure | Search Console | Technical SEO, CMS | indexation packet |
| no impressions / weak targeting | Analytics | Keyword Research | query-target review |
| low CTR | GM | Editor, CTA | metadata or framing recommendation |
| ranking decline | Keyword Research | GEO | intent / SERP diagnosis |
| traffic decay | Analytics | GM | refresh recommendation packet |
| AI citation gap/loss | GEO | Editor, Writer | answerability recommendation |
| stale backlog | GM | owning specialist | reassignment or escalation |

## Report schema

```yaml
performance_report:
  request_id: string
  report_type: post_publish | weekly | monthly | anomaly
  date_range: string
  scope:
    urls: [string]
    clusters: [string]
  summary:
    wins: [string]
    losses: [string]
    blockers: [string]
  metrics:
    tracked_live_pages: string
    inventory_coverage: string
    indexed_urls: string
    indexing_latency: string
    clicks: string
    impressions: string
    ctr: string
    rankings: [string]
    ai_mentions: [string]
    ai_citations: [string]
    conversions_or_proxy: [string]
    refresh_backlog: string
  triggered_follow_ups:
    - url: string
      cluster: string
      trigger_type: string
      trigger_detail: string
      action: string
      owner_agent: string
      owner_stage: string
      due_at: string
      severity: low | medium | high
      status: open | queued | requeued | escalated | closed
      approval_required_from: none | seo_gm | sebastian
      requeue_reason: none | deindexation | traffic_decay | ctr_decay | ai_citation_loss | ranking_decline | no_index
      attribution: observed | likely | unresolved | escalated
      next_step: string
  assumptions: [string]
  unresolved_risks: [string]
  recommendations:
    - action: string
      owner_agent: string
      risk_classification: R0 | R1 | R2 | R3 | R4
      approval_required_from: none | seo_gm | sebastian
      rationale: string
```

## Approval boundaries

This control loop may automatically detect and route work, but it may not cross these gates:

- no final public content change without Sebastian approval
- no competitor/comparison/alternatives work without configured approval path
- no credential-sensitive action
- no Search Console submission without the existing authenticated browser session and approval path
- no irreversible live-site change without configured approval path

## Recommended implementation order

1. Stand up the content inventory and follow-up queue.
2. Produce the first weekly operating report manually from available sources.
3. Enforce indexation thresholds for all pages published in the last 30 days.
4. Add AI citation tracking for AEO-priority pages only.
5. Tune thresholds after 4 weekly cycles using observed false-positive and false-negative rates.

## Assumptions

- connectAI blog inventory and publish history can be assembled from current CMS or repo metadata.
- GSC, analytics, and AI citation data sources either already exist or can be manually collected during the first operating cycle.
- "AI citation" can begin as a manually maintained observation set before any automation exists.
- Cluster medians and stable baselines do not exist yet, so first-pass thresholds use fixed floors.

## Unresolved risks

- The source of truth for live blog inventory is not yet identified in this repo.
- No local evidence in this workspace shows a canonical SEO reporting pipeline; first cycle uses manual reporting and then migrates to automated source ingest.
- AI citation measurement method is still undefined and needs GM confirmation before automation.
- If analytics and GSC materially disagree, attribution must escalate to GM before public-content recommendations.
- Owner routing for some threshold groups depends on reliable CMS ownership metadata.

## Done / not-done verdict against success metrics

- `all live pages tracked`: conditionally done by specification, pending inventory population.
- `reports on cadence`: conditionally done by specification, pending operational execution.
- `indexing failures caught`: done by this issue (thresholds + routing + requeue/escalation).
- `refresh actions assigned`: done by this issue (routing and thresholds now explicit).

Overall verdict: not done on operational rollout, done on the control-loop specification required to start execution.
